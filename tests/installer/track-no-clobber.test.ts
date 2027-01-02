import { spawnSync } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { readStampedTools } from '../../src/core/agent-frontmatter.js';
import { TRACKER_MCP_SERVERS_DEFAULT, trackerServerTools } from '../../src/core/tracker.js';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from '../helpers.js';

const ownTrack = '---\nname: Track\ndescription: My tracker agent\n---\n';
let home: string;
let work: string;
let shipped: string;
let setup: string;
let userAgent: string;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-track-owner-'));
  work = path.join(home, 'work');
  shipped = path.join(home, '.claude', 'agents', 'devflow', 'track.md');
  setup = path.join(home, '.claude', 'agents', 'devflow', 'setup.md');
  userAgent = path.join(home, '.claude', 'agents', 'team', 'my-agent.md');
  await fs.mkdir(work);
});

afterEach(async () => { await fs.rm(home, { recursive: true, force: true }); });

function init(...args: string[]): string {
  const result = spawnSync(process.execPath, managedCliArgs([requireBuiltCli(), 'init', ...args]), {
    cwd: work, env: sandboxEnv(home), encoding: 'utf-8', timeout: 90_000,
  });
  const out = `${result.stdout}${result.stderr}`;
  expect(result.status, out).toBe(0);
  return out;
}

const fresh = () => init('--recommended', '--no-ambient', '--no-memory');

async function writeUserAgent(contents: string) {
  await fs.mkdir(path.dirname(userAgent), { recursive: true });
  await fs.writeFile(userAgent, contents);
}

async function expectSkip(out: string) {
  await expect(fs.lstat(shipped)).rejects.toHaveProperty('code', 'ENOENT');
  expect(await fs.readFile(userAgent, 'utf-8')).toBe(ownTrack);
  expect(out.split('\n').filter(line => line.includes(userAgent))).toEqual([
    expect.stringContaining(`Skipped devflow's Track agent: ${userAgent} already defines Track. Commands still spawn Track by name, so your agent receives the tracker operations.`),
  ]);
  expect(out).toContain('Your Track agent then handles issue text and the text it posts. Devflow does not check that agent.');
}

it('skips the shipped agent and warns once if the user owns Track', async () => {
  await writeUserAgent(ownTrack);
  await expectSkip(fresh());
}, 100_000);

it('removes an earlier copy on partial init if the user owns Track', async () => {
  await writeUserAgent(ownTrack.replace('name: Track', 'name: track'));
  fresh();
  expect(await fs.readFile(shipped, 'utf-8')).toMatch(/^name: Track$/m);
  await writeUserAgent(ownTrack);
  await fs.rm(setup);

  await expectSkip(init('--plugin=plan'));
  const stamp = readStampedTools(await fs.readFile(setup, 'utf-8'));
  expect(stamp).toEqual({ ok: true, value: trackerServerTools(TRACKER_MCP_SERVERS_DEFAULT) });
}, 190_000);
