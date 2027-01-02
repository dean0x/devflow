import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';

import { skillFolderName } from '../src/core/plugins.js';
import { sandboxEnv } from './helpers.js';
import { swapFolderIn } from '../src/targets/claude-code/folder-swap.js';
import { makeHome, openSession, put, removeHome } from './installer/install-backup-harness.js';
import { makeV2LogRow, runJsonHelper, seedCurationTree, snapshotTree } from './decisions/curation-fixtures.js';

const HOLD_SCRIPT = `
$ErrorActionPreference = 'Stop'
$file = [IO.File]::Open($env:DEVFLOW_TEST_HELD_FILE, 'Open', 'Read', 'ReadWrite')
try {
  [Console]::WriteLine('held')
  [Console]::Out.Flush()
  [void][Console]::ReadLine()
} finally {
  $file.Dispose()
}`;

async function withFileHeld<T>(file: string, run: (release: () => Promise<void>) => Promise<T>): Promise<T> {
  // PowerShell writes its own files below the home folder, so that folder is not the one under test.
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'file-hold-home-'));
  const child = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(HOLD_SCRIPT, 'utf16le').toString('base64'),
  ], {
    env: sandboxEnv(home, { DEVFLOW_TEST_HELD_FILE: file }),
    timeout: 12_000,
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  let startError: Error | undefined;
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  child.on('error', error => { startError = error; });
  child.stdin.on('error', error => { startError = error; });
  const closed = new Promise<number | null>(resolve => child.once('close', resolve));
  const release = async () => {
    child.stdin.end();
    const code = await closed;
    if (code !== 0) throw startError ?? new Error(`File hold process exited with ${code}: ${stderr}`);
  };
  try {
    await vi.waitFor(() => {
      expect(stdout).toMatch(/^held\r?\n/m);
    }, { timeout: 10_000 });
    return await run(release);
  } finally {
    try {
      await release();
    } finally {
      await fs.rm(home, { recursive: true, force: true, maxRetries: 4 });
    }
  }
}

describe.skipIf(process.platform !== 'win32')('Windows file holds', () => {
  it.each(['decisions-ledger.jsonl', 'index.md'])('keeps the number free when %s is held', async name => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'curation-hold-')));
    try {
      const paths = seedCurationTree(root, { log: [makeV2LogRow()] });
      const assign = () => runJsonHelper(root, ['assign-anchor', 'decision', 'obs_store_one']);
      await fs.writeFile(paths.ledger, '');
      await fs.writeFile(path.join(paths.curationDir, 'index.md'), 'old index\n');
      const before = snapshotTree(paths.curationDir);
      await withFileHeld(path.join(paths.curationDir, name), async () => {
        const failed = assign();
        expect(failed).toMatchObject({ code: 1, stdout: '', stderr: expect.stringMatching(/EPERM|EBUSY|EACCES/) });
        expect(snapshotTree(paths.curationDir)).toEqual(before);
      });
      expect(assign()).toMatchObject({ code: 0, stdout: expect.stringContaining('ADR-001') });
      expect(assign()).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('already promoted') });
      expect((await fs.readdir(paths.curationDir)).sort()).toEqual([
        'decisions-ledger.jsonl', 'decisions-log.jsonl', 'decisions.md', 'index.md', 'pitfalls.md',
      ]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 16_000);

  it.each([{ releaseEarly: true }, { releaseEarly: false }])('preserves a whole skill folder when releaseEarly is $releaseEarly', async ({ releaseEarly }) => {
    const home = await makeHome();
    const skill = `skills/${skillFolderName('compliance')}`;
    const oldFiles = { 'SKILL.md': 'old skill', 'references/detection.md': 'old reference' };
    const newFiles = { 'SKILL.md': 'new skill', 'references/detection.md': 'new reference' };
    try {
      for (const [relative, bytes] of Object.entries(oldFiles)) await put(home, `${skill}/${relative}`, bytes);
      for (const [relative, bytes] of Object.entries(newFiles)) await put(home, `stage/${relative}`, bytes);
      const target = path.join(home.claudeDir, skill);
      const aside = `${target}.old`;
      const staged = path.join(home.claudeDir, 'stage');
      const backups = await openSession(home);
      await withFileHeld(path.join(target, 'SKILL.md'), async release => {
        const wait = vi.fn(async (ms: number) => {
          if (releaseEarly) await release();
          await delay(ms);
        });
        const swap = swapFolderIn({
          target, aside, staged, backups, links: { replacedLinks: [] }, retry: { delay: wait },
          mergeInto: async () => { throw new Error('The old folder must not be merged'); },
        });
        if (releaseEarly) await expect(swap).resolves.toBe('swapped');
        else await expect(swap).rejects.toMatchObject({ code: expect.stringMatching(/^(EPERM|EBUSY|EACCES)$/) });
        expect(wait).toHaveBeenCalledTimes(releaseEarly ? 1 : 4);
      });

      for (const [relative, bytes] of Object.entries(releaseEarly ? newFiles : oldFiles)) {
        expect(await fs.readFile(path.join(target, relative), 'utf8')).toBe(bytes);
      }
      await expect(fs.lstat(aside)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await removeHome(home);
    }
  }, 16_000);
});
