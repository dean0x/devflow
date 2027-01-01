import { execFileSync, spawnSync } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ALL_SWITCHES_ON } from '../../src/core/curation-variants.js';
import { DEVFLOW_PLUGINS, buildAssetMaps } from '../../src/core/plugins.js';
import { installViaFileCopy } from '../../src/targets/claude-code/installer.js';
import { managedCliArgs, requireBuiltCli, sandboxEnv, testBackups } from '../helpers.js';

const plugins = DEVFLOW_PLUGINS.filter(plugin => plugin.name === 'devflow-plan');
let home: string;
let claudeDir: string;
let devflowDir: string;
let track: string;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-track-install-'));
  claudeDir = path.join(home, '.claude');
  devflowDir = path.join(home, '.devflow');
  track = path.join(claudeDir, 'agents', 'devflow', 'track.md');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(home, { recursive: true, force: true });
});

async function install(warnings: string[] = []) {
  return installViaFileCopy({
    claudeDir, devflowDir, plugins, ...buildAssetMaps(plugins), switches: ALL_SWITCHES_ON,
    isPartialInstall: true, spinner: { start() {}, stop() {}, message() {} },
    backups: await testBackups(home), warn: message => warnings.push(message),
  });
}

async function linkTrack() {
  const outside = path.join(home, 'outside.md');
  await fs.mkdir(path.dirname(track), { recursive: true });
  await fs.writeFile(outside, 'Keep this file.\n');
  await fs.symlink(outside, track);
  return outside;
}

it('replaces the Track link without a write to its target', async () => {
  const outside = await linkTrack();

  const report = await install();

  expect(report.replacedLinks).toContain(track);
  expect((await fs.lstat(track)).isFile()).toBe(true);
  expect(await fs.readFile(track, 'utf-8')).toMatch(/^name: Track$/m);
  expect(await fs.readFile(outside, 'utf-8')).toBe('Keep this file.\n');
});

it('warns on a failed Track promotion and keeps the link and its target intact', async () => {
  const outside = await linkTrack();
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === track) throw new Error('Track write error');
    await rename(from, to);
  });
  const warnings: string[] = [];

  const report = await install(warnings);

  expect(warnings).toEqual([expect.stringContaining('Track write error')]);
  expect(report.replacedLinks).not.toContain(track);
  expect(await fs.readlink(track)).toBe(outside);
  expect(await fs.readFile(outside, 'utf-8')).toBe('Keep this file.\n');
  expect(await fs.readdir(path.dirname(track))).not.toContain(`track.md.tmp.${process.pid}`);
});

it.each(['absolute', 'relative'])('prints the installed tracker reference folder for an %s config path', async kind => {
  const work = path.join(home, 'work');
  await fs.mkdir(work);
  const configured = kind === 'absolute' ? path.join(home, 'custom-claude') : 'custom-claude';
  const config = kind === 'absolute' ? configured : claudeDir;
  await fs.mkdir(config);
  const env = sandboxEnv(home, { CLAUDE_CONFIG_DIR: configured });
  const result = spawnSync(process.execPath, managedCliArgs([requireBuiltCli(), 'init', '--recommended', '--no-ambient', '--no-memory']), {
    cwd: work, env, encoding: 'utf-8', timeout: 90_000,
  });
  expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
  const agent = await fs.readFile(path.join(config, 'agents', 'devflow', 'track.md'), 'utf-8');
  const line = 'd="${CLAUDE_CONFIG_DIR:-}"; case "$d" in /*) ;; *) d="$HOME/.claude" ;; esac; printf \'%s\\n\' "$d/skills/devflow:git/references"';
  expect(agent).toContain(`\`\`\`bash\n${line}\n\`\`\``);
  const script = path.join(work, 'reference-path.sh');
  await fs.writeFile(script, `${line}\n`);

  const refs = execFileSync('/bin/bash', [script], { cwd: work, env, encoding: 'utf-8', timeout: 5_000 }).trim();

  expect(refs).toBe(path.join(config, 'skills', 'devflow:git', 'references'));
  expect((await fs.stat(path.join(refs, 'tracker', '_contract.md'))).isFile()).toBe(true);
}, 100_000);
