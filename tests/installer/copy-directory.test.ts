import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { copyDirectory } from '../../src/targets/claude-code/installer.js';

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-copy-directory-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const exists = (file: string): Promise<boolean> => fs.access(file).then(() => true, () => false);


describe('copyDirectory skips the source paths it is told to', () => {
  let src: string;
  let dest: string;

  beforeEach(async () => {
    src = path.join(root, 'src');
    dest = path.join(root, 'dest');
    await fs.mkdir(path.join(src, 'sub', 'deep'), { recursive: true });
    await fs.writeFile(path.join(src, 'top.txt'), 'top', 'utf-8');
    await fs.writeFile(path.join(src, 'sub', 'keep.txt'), 'keep', 'utf-8');
    await fs.writeFile(path.join(src, 'sub', 'skip.txt'), 'skip', 'utf-8');
    await fs.writeFile(path.join(src, 'sub', 'deep', 'inner.txt'), 'inner', 'utf-8');
  });

  it('copies the whole tree when no exclude set is given', async () => {
    await copyDirectory(src, dest);
    expect(await fs.readFile(path.join(dest, 'top.txt'), 'utf-8')).toBe('top');
    expect(await fs.readFile(path.join(dest, 'sub', 'skip.txt'), 'utf-8')).toBe('skip');
    expect(await fs.readFile(path.join(dest, 'sub', 'deep', 'inner.txt'), 'utf-8')).toBe('inner');
  });

  it('skips an excluded file at depth and copies its siblings', async () => {
    await copyDirectory(src, dest, new Set([path.join(src, 'sub', 'skip.txt')]));
    expect(await exists(path.join(dest, 'sub', 'skip.txt'))).toBe(false);
    expect(await fs.readFile(path.join(dest, 'sub', 'keep.txt'), 'utf-8')).toBe('keep');
    expect(await fs.readFile(path.join(dest, 'top.txt'), 'utf-8')).toBe('top');
  });

  it('skips an excluded directory with everything below it', async () => {
    await copyDirectory(src, dest, new Set([path.join(src, 'sub', 'deep')]));
    expect(await exists(path.join(dest, 'sub', 'deep'))).toBe(false);
    expect(await exists(path.join(dest, 'sub', 'keep.txt'))).toBe(true);
  });

  it('matches whole source paths, not names: the same file name elsewhere is still copied', async () => {
    await fs.writeFile(path.join(src, 'sub', 'top.txt'), 'nested', 'utf-8');
    await copyDirectory(src, dest, new Set([path.join(src, 'top.txt')]));
    expect(await exists(path.join(dest, 'top.txt'))).toBe(false);
    expect(await fs.readFile(path.join(dest, 'sub', 'top.txt'), 'utf-8')).toBe('nested');
  });

  it('never changes the source tree', async () => {
    await copyDirectory(src, dest, new Set([path.join(src, 'sub', 'skip.txt')]));
    expect(await fs.readFile(path.join(src, 'sub', 'skip.txt'), 'utf-8')).toBe('skip');
  });
});
