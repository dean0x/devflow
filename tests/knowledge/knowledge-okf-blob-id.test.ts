import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const helper = resolve(import.meta.dirname, '../../src/assets/scripts/knowledge-okf.cjs');
const { blobId, main } = createRequire(import.meta.url)(helper) as {
  blobId: (info: { objectFormat: string }, bytes: Buffer) => string;
  main: (argv: string[], deps: object) => Promise<{ code: number; line: string }>;
};
const KB = '.devflow/features/a/KNOWLEDGE.md';
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function repository(objectFormat: string) {
  const root = mkdtempSync(join(tmpdir(), 'devflow-okf-blob-'));
  roots.push(root);
  const env = { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  const write = (name: string, bytes: string | Buffer) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), bytes);
  };
  git('init', '-q', '-b', 'main', `--object-format=${objectFormat}`);
  return { root, env, git, write };
}

describe.each(['sha1', 'sha256'])('blob ID in a %s repository', (objectFormat) => {
  it.each([
    ['empty', Buffer.alloc(0)],
    ['small', Buffer.from('# Title\n')],
    ['one byte below 64 KB', Buffer.alloc(64 * 1024 - 1, 'x')],
    ['64 KB', Buffer.alloc(64 * 1024, 'x')],
    ['one byte above 64 KB', Buffer.alloc(64 * 1024 + 1, 'x')],
    ['1 MB', Buffer.alloc(1024 * 1024, 'line\n')],
    ['non-ASCII text', Buffer.from('é — 知識 🧠\r\n')],
    ['bytes that are not UTF-8', Buffer.from([0, 0xff, 0xfe, 0x0d, 0x0a, 0x80])],
  ])('is equal to the ID from Git for %s', (_, bytes) => {
    const f = repository(objectFormat);
    f.write('input', bytes);
    // Git reads the file itself. A large standard input can stop Git on macOS.
    expect(blobId({ objectFormat }, bytes)).toBe(f.git('hash-object', '--no-filters', 'input'));
  });

  it('lets a conversion of non-ASCII knowledge pass its commit proof', async () => {
    const f = repository(objectFormat);
    f.write(KB, '---\nname: 知識\ndescription: Déjà vu.\n---\nBody — 🧠.\n');
    f.write('.devflow/features/index.md', '# Feature Knowledge\n\n- **a** — area — Déjà vu.\n');
    f.git('add', '--', '.devflow');
    f.git('commit', '-qm', 'base');
    const result = await main([process.execPath, helper, 'migrate'], { cwd: f.root, env: f.env });
    expect(result.line).toMatch(/^KB_MIGRATION: done \(2 files, commit [0-9a-f]{12}\)$/);
    expect(f.git('rev-parse', `HEAD:${KB}`)).toBe(blobId({ objectFormat }, readFileSync(join(f.root, KB))));
  });
});
