import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';

import { copyDirectory } from '../../src/targets/claude-code/installer.js';
import { makeHome, removeHome } from './install-backup-harness.js';

it('counts entries across the whole copy source and closes each folder', async ({ onTestFinished }) => {
  const home = await makeHome();
  onTestFinished(() => removeHome(home));
  const src = path.join(home.home, 'source');
  const dirs = ['a', 'b'].map(name => path.join(src, name));
  for (const dir of dirs) {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'excluded'), 'not copied');
  }
  const open = fs.opendir.bind(fs);
  const closed: string[] = [];
  const spy = vi.spyOn(fs, 'opendir').mockImplementation(async (file, opts) => {
    const dir = await open(file, opts);
    if (!dirs.includes(String(file))) return dir;
    const entry = await dir.read();
    let left = 5_000;
    const close = dir.close.bind(dir);
    return Object.assign(dir, {
      read: async () => left-- > 0 ? entry : null,
      close: async () => { await close(); closed.push(String(file)); },
    });
  });
  onTestFinished(() => spy.mockRestore());

  const exclude = new Set(dirs.map(dir => path.join(dir, 'excluded')));
  await expect(copyDirectory(src, path.join(home.home, 'copy'), exclude)).rejects.toMatchObject({ code: 'copy-source-entry-limit' });
  expect(closed.sort()).toEqual(dirs);
});
