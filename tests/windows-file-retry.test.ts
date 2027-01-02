import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';

import { skillFolderName } from '../src/core/plugins.js';
import { swapFolderIn } from '../src/targets/claude-code/folder-swap.js';
import { makeHome, openSession, put, removeHome } from './installer/install-backup-harness.js';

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
  const child = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(HOLD_SCRIPT, 'utf16le').toString('base64'),
  ], {
    env: { ...process.env, DEVFLOW_TEST_HELD_FILE: file },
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
    await release();
  }
}

describe.skipIf(process.platform !== 'win32')('Windows file holds', () => {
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
