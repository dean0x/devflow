import { execFileSync, type ExecFileSyncOptionsWithBufferEncoding } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const helper = resolve(import.meta.dirname, '../../src/assets/scripts/knowledge-okf.cjs');
const requireScript = createRequire(import.meta.url);
const fs: typeof import('node:fs') = requireScript('node:fs');
const { main } = requireScript(helper) as {
  main: (argv: string[], deps: object) => Promise<{ code: number; line: string; notices: string[] }>;
};
const KB = '.devflow/features/a/KNOWLEDGE.md';
const INDEX = '.devflow/features/index.md';
const LOCK = '.git/devflow-knowledge.lock';
const JOURNAL = '.git/devflow-knowledge.journal';
const LEGACY = '---\nname: A\ndescription: A.\ncategory: area\nupdated: 2026-01-01\n---\nBody.\n';
const OKF = '---\ntype: Feature Knowledge\ntitle: A\ndescription: A.\ntags: [area]\nupdated: 2026-01-01\n---\nBody.\n';
const LEGACY_INDEX = '# Feature Knowledge\n\n- **a** — area — A.\n';
const OKF_INDEX = '---\nokf_version: "0.3"\n---\n\n# Feature Knowledge\n\n* [area](a/KNOWLEDGE.md) - A.\n';
const OLD = 'unrelated.txt';
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

type Exec = (file: string, args: string[], options: ExecFileSyncOptionsWithBufferEncoding) => Buffer;
const testIdentity = { pid: 23, uid: process.getuid?.(), hostname: 'test-host', bootId: 'unknown', namespace: 'pid:[12]' };
type Identity = Omit<typeof testIdentity, 'namespace'> & { namespace: string | null };
function fixture(state: 'normal' | 'unborn' | 'no repository' | 'bare' = 'normal') {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-okf-migrate-')));
  roots.push(base);
  const root = join(base, 'repo');
  const home = join(base, 'home');
  mkdirSync(home);
  mkdirSync(root);
  const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  const path = (name: string) => join(root, name);
  const write = (name: string, bytes: string | Buffer) => {
    mkdirSync(dirname(path(name)), { recursive: true });
    writeFileSync(path(name), bytes);
  };
  const read = (name: string) => readFileSync(path(name), 'utf8');
  const layers = (name: string) => [read(name), git('show', `:${name}`), git('show', `HEAD:${name}`)];
  const head = () => git('rev-parse', 'HEAD').trim();
  const snapshot = () => ({ status: git('--no-optional-locks', 'status', '--porcelain=v1'), head: head(),
    index: readFileSync(path('.git/index')) });
  const migrate = (deps: { cut?: (point: string) => void | Promise<void>; exec?: Exec; read?: (...args: unknown[]) => unknown;
    identity?: Identity } = {}) =>
    main([process.execPath, helper, 'migrate'], { cwd: root, env, ...deps });
  const hook = (body: string) => {
    git('config', 'core.hooksPath', '.git/local-hooks');
    write('.git/local-hooks/pre-commit', `#!/bin/sh\n${body}\n`);
    chmodSync(path('.git/local-hooks/pre-commit'), 0o755);
  };
  if (state !== 'no repository') git('init', '-q', '-b', 'main', ...(state === 'bare' ? ['--bare'] : []));
  if (state === 'normal') {
    write(KB, LEGACY);
    write(INDEX, LEGACY_INDEX);
    write(OLD, 'base\n');
    git('add', '--', KB, INDEX, OLD);
    git('commit', '-qm', 'base');
  }
  return { root, env, path, read, write, git, migrate, hook, head, layers, snapshot };
}

function expectReleased(f: ReturnType<typeof fixture>) {
  expect(existsSync(f.path(LOCK))).toBe(false);
  expect(existsSync(f.path(JOURNAL))).toBe(false);
}

it.each([
  ['write-ls-files', 'after-journal'],
  ['precommit-ls-files', 'before-commit'],
] as const)('reports %s when the shared index proof fails', async (site, checkpoint) => {
  const f = fixture();
  const before = f.head();
  let armed = false;
  const cut = (point: string) => { if (point === checkpoint) armed = true; };
  const exec: Exec = (file, args, options) => {
    if (armed && file === 'git' && args[3] === 'ls-files') {
      throw Object.assign(new Error('child failed'), { status: 42, signal: null, stderr: Buffer.from(LEGACY) });
    }
    return execFileSync(file, args, options);
  };
  const result = await f.migrate({ cut, exec });
  expect(result.code).toBe(1);
  expect(result.line).toMatch(new RegExp(`^KB_MIGRATION: failed \\(git proof; site=${site}; git=ls-files; timeout=no; exit=42; signal=none\\) — kept:`));
  expect(f.head()).toBe(before);
  expect(existsSync(f.path(JOURNAL))).toBe(true);
  expect(existsSync(f.path(LOCK))).toBe(false);
});

describe('OKF migration admission', () => {
  it.each([
    ['unreadable namespace', { ...testIdentity, namespace: null }],
    ['unsupported hostname', { ...testIdentity, hostname: 'bad host' }],
    ['oversize owner record', { ...testIdentity, hostname: 'h'.repeat(256) }],
  ] as const)('leaves no lock residue on repeated refusal: %s', async (_reason, identity) => {
    const f = fixture();
    const before = readdirSync(f.path('.git'));
    const check = await main([process.execPath, helper, 'check', 'a'], { cwd: f.root, env: f.env, identity });
    const attempts = [await f.migrate({ identity }), await f.migrate({ identity })];
    expect({ check, attempts, entries: readdirSync(f.path('.git')) }).toMatchObject({
      check: { code: 2, line: 'KB_CHECK: refused (host identity) — paths: none' },
      attempts: Array.from({ length: 2 }, () => ({ code: 2, line: 'KB_MIGRATION: skipped (host identity) — paths: none' })),
      entries: before,
    });
  });

  it('removes its temp when it cannot finish the holder write', async () => {
    const f = fixture();
    const before = readdirSync(f.path('.git'));
    const sync = vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => { throw new Error('holder sync failed'); });
    try {
      const result = await f.migrate();
      expect({ result, entries: readdirSync(f.path('.git')) }).toMatchObject({
        result: { code: 2, line: 'KB_MIGRATION: skipped (lock setup) — paths: none' },
        entries: before,
      });
    } finally { sync.mockRestore(); }
  });

  it.each(['no repository', 'unborn', 'bare'] as const)('skips a %s checkout', async (state) => {
    const f = fixture(state);
    const before = readdirSync(f.root);
    const result = await f.migrate();
    expect(result).toMatchObject({ code: 2, line: expect.stringMatching(/^KB_MIGRATION: skipped \((no work tree|unborn branch)\)/) });
    expect(readdirSync(f.root)).toEqual(before);
    expectReleased(f);
  });

  it.each([
    ['detached HEAD', (f) => f.git('checkout', '--detach', '-q'), 'detached HEAD'],
    ['modified KB', (f) => f.write(KB, `${LEGACY}changed\n`), 'dirty'],
    ['converted only on disk', (f) => f.write(KB, OKF), 'dirty'],
    ['deleted KB', (f) => unlinkSync(f.path(KB)), 'dirty'],
    ['staged KB', (f) => { f.write(KB, OKF); f.git('add', '--', KB); }, 'dirty'],
    ['mode-only change', (f) => chmodSync(f.path(KB), 0o755), 'dirty'],
    ['unmerged KB', (f) => {
      const blob = f.git('rev-parse', `HEAD:${KB}`).trim();
      const env = { ...f.env, GIT_OPTIONAL_LOCKS: '0' };
      execFileSync('git', ['update-index', '--index-info'], { cwd: f.root, env,
        input: `0 ${'0'.repeat(40)}\t${KB}\n100644 ${blob} 1\t${KB}\n100644 ${blob} 2\t${KB}\n` });
    }, 'dirty'],
    ['untracked KB', (f) => f.write(KB.replace('/a/', '/b/'), LEGACY), 'dirty'],
    ['deleted index', (f) => unlinkSync(f.path(INDEX)), 'dirty'],
    ['dirty complete index', (f) => f.write(INDEX, OKF_INDEX), 'dirty'],
    ['staged index', (f) => { f.write(INDEX, OKF_INDEX); f.git('add', '--', INDEX); }, 'dirty'],
    ['untracked index', (f) => { f.git('rm', '--cached', '-q', INDEX); f.git('commit', '-qm', 'remove index'); }, 'dirty'],
    ['unconvertible tracked KB', (f) => { f.write(KB, 'not a KB\n'); f.git('commit', '-qam', 'bad KB'); }, 'unconvertible'],
    ['filter on output', (f) => {
      f.git('config', 'filter.probe.clean', 'sed "/^type: /d"');
      f.write('.gitattributes', '*.md filter=probe\n');
    }, 'unsupported git transform'],
    ['CRLF KB under a line-ending rule', (f) => {
      f.write(KB, LEGACY.replaceAll('\n', '\r\n'));
      f.git('commit', '-qam', 'CRLF KB');
      f.write('.gitattributes', '* text=auto eol=lf\n');
    }, 'unsupported git transform'],
    ['linked KB', (f) => { renameSync(f.path(KB), f.path('kept')); symlinkSync(f.path('kept'), f.path(KB)); }, 'unsafe path'],
    ['hard-linked KB', (f) => linkSync(f.path(KB), f.path('kept')), 'unsafe path'],
    ['FIFO KB', (f) => { unlinkSync(f.path(KB)); execFileSync('mkfifo', [f.path(KB)]); }, 'unsafe path'],
    ['linked ancestor', (f) => {
      renameSync(f.path('.devflow/features/a'), f.path('kept'));
      symlinkSync(f.path('kept'), f.path('.devflow/features/a'));
    }, 'unsafe path'],
  ] satisfies [string, (f: ReturnType<typeof fixture>) => void, string][])('leaves every Git layer intact with a %s', async (_name, mutate, reason) => {
    const f = fixture();
    mutate(f);
    const before = f.snapshot();
    expect(await f.migrate()).toMatchObject({ code: 2, line: expect.stringContaining(`skipped (${reason})`) });
    expect(f.snapshot()).toEqual(before);
    expectReleased(f);
  });

  it('counts the index in the 501-path cap before any write', async () => {
    const f = fixture();
    for (let i = 0; i < 500; i++) f.write(KB.replace('/a/', `/kb-${i}/`), LEGACY);
    f.git('add', '--', '.devflow/features');
    f.git('commit', '-qm', '501 slugs');
    const before = f.snapshot();
    expect(await f.migrate()).toMatchObject({ code: 2, line: expect.stringContaining('skipped (limit)') });
    expect(f.snapshot()).toEqual(before);
    expectReleased(f);
  });

  it('skips if the staged-set proof exceeds the Git output cap', async () => {
    const f = fixture();
    const exec: Exec = (file, args, options) => args.includes('--cached') ? Buffer.alloc(1024 * 1024 + 1) : execFileSync(file, args, options);
    expect(await f.migrate({ exec })).toMatchObject({ code: 2, line: expect.stringContaining('skipped (error)') });
    expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
    expectReleased(f);
  });

  it('limits status output to twenty safe paths', async () => {
    const f = fixture();
    for (let i = 0; i < 25; i++) f.write(KB.replace('/a/', `/kb-${i}/`), LEGACY);
    const { line } = await f.migrate();
    expect(line).toContain('skipped (dirty)');
    expect(line.match(/KNOWLEDGE\.md/g)).toHaveLength(20);
    expect(line).toContain('+5 more');
  });
});

describe('OKF migration transaction', () => {
  it('commits the exact deltas in one commit and preserves unrelated staged and disk edits', async () => {
    const f = fixture();
    const base = f.head();
    f.write(OLD, 'staged\n');
    f.git('add', '--', OLD);
    f.write(OLD, 'disk\n');
    const result = await f.migrate();
    expect(result).toMatchObject({ code: 0, line: `KB_MIGRATION: done (2 files, commit ${f.head().slice(0, 12)})` });
    expect(f.git('show', '-s', '--format=%P')).toBe(`${base}\n`);
    expect(f.git('symbolic-ref', 'HEAD')).toBe('refs/heads/main\n');
    expect(f.git('diff-tree', '--no-commit-id', '-r', '--name-only', 'HEAD').trim().split('\n')).toEqual([KB, INDEX]);
    expect(f.layers(KB)).toEqual([OKF, OKF, OKF]);
    expect(f.layers(INDEX)).toEqual([OKF_INDEX, OKF_INDEX, OKF_INDEX]);
    expect(f.layers(OLD)).toEqual(['disk\n', 'staged\n', 'base\n']);
    expect(f.git('ls-tree', 'HEAD', '--', KB, INDEX).match(/^100644 /gm)).toHaveLength(2);
    expectReleased(f);
  });

  it.each([
    ['text=auto eol=lf', (f) => f.write('.gitattributes', '* text=auto eol=lf\n')],
    ['text=auto', (f) => f.write('.gitattributes', '* text=auto\n')],
    ['autocrlf=true', (f) => f.git('config', 'core.autocrlf', 'true')],
    ['autocrlf=input', (f) => f.git('config', 'core.autocrlf', 'input')],
  ] satisfies [string, (f: ReturnType<typeof fixture>) => void][])('commits the exact bytes with only the line-ending rule %s', async (_name, rule) => {
    const f = fixture();
    rule(f);
    expect(await f.migrate()).toMatchObject({ code: 0, line: `KB_MIGRATION: done (2 files, commit ${f.head().slice(0, 12)})` });
    expect(f.layers(KB)).toEqual([OKF, OKF, OKF]);
    expect(f.layers(INDEX)).toEqual([OKF_INDEX, OKF_INDEX, OKF_INDEX]);
    expectReleased(f);
  });

  it.each([
    ['a filter', (f) => f.write('.gitattributes', '* text=auto eol=lf\n*.md filter=probe\n')],
    ['a line-ending rule for a CRLF file', (f) => f.write('.gitattributes', '* text=auto eol=lf\n')],
  ] satisfies [string, (f: ReturnType<typeof fixture>) => void][])('rolls back if %s appears before the commit', async (_name, rule) => {
    const f = fixture();
    const other = KB.replace('/a/', '/b/');
    f.write(other, OKF.replaceAll('\n', '\r\n'));
    f.git('add', '--', other);
    f.git('commit', '-qm', 'CRLF KB');
    const base = f.head();
    const result = await f.migrate({ cut: (point) => { if (point === 'before-commit') rule(f); } });
    expect(result).toMatchObject({ code: 1, line: expect.stringContaining('failed (unsupported git transform)') });
    expect(f.head()).toBe(base);
    expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
    expectReleased(f);
  });

  it.each(['commit', 'rollback'] as const)('reports the %s outcome if lock release fails', async (outcome) => {
    const f = fixture();
    const base = f.head();
    const rmdir = vi.spyOn(fs, 'rmdirSync');
    const edit = 'user edit\n';
    const cut = (point: string) => {
      if (point === 'before-commit' && outcome === 'rollback') f.write(KB, edit);
      if (point === 'after-lock-holder-removal') {
        rmdir.mockImplementationOnce(() => { throw Object.assign(new Error('lock release failed'), { code: 'EACCES' }); });
      }
    };
    try {
      const result = await f.migrate({ cut });
      const commit = outcome === 'commit' ? `; commit ${f.head().slice(0, 12)}` : '';
      const paths = outcome === 'commit' ? `${LOCK}, ${KB}, ${INDEX}` : `${LOCK}, ${KB}`;
      expect(result).toMatchObject({ code: 1, line: `KB_MIGRATION: failed (cleanup${commit}) — kept: ${paths}` });
      expect(existsSync(f.path(LOCK))).toBe(true);
      expect(existsSync(f.path(JOURNAL))).toBe(false);
      if (outcome === 'commit') {
        expect(f.git('show', '-s', '--format=%P')).toBe(`${base}\n`);
        expect(f.layers(KB)).toEqual([OKF, OKF, OKF]);
        expect(f.layers(INDEX)).toEqual([OKF_INDEX, OKF_INDEX, OKF_INDEX]);
      } else {
        expect(f.head()).toBe(base);
        expect(f.layers(KB)).toEqual([edit, LEGACY, LEGACY]);
        expect(f.layers(INDEX)).toEqual([LEGACY_INDEX, LEGACY_INDEX, LEGACY_INDEX]);
      }
    } finally { rmdir.mockRestore(); }
  });

  it('records the rename before a failed verification read', async () => {
    const f = fixture();
    const lib = resolve(dirname(helper), 'lib/project-config.cjs');
    const { readBoundedRegularFile } = createRequire(import.meta.url)(lib) as {
      readBoundedRegularFile: (...args: unknown[]) => unknown;
    };
    let failNextRead = false;
    let fired = false;
    const result = await f.migrate({
      cut: (point) => { if (point === 'after-rename' && !fired) failNextRead = true; },
      read: (...args) => {
        if (args[0] === f.path(KB) && failNextRead) {
          failNextRead = false;
          fired = true;
          return { kind: 'error' };
        }
        return readBoundedRegularFile(...args);
      },
    });
    expect(result.line).toContain('failed (read after write)');
    expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
    expect(f.layers(INDEX)).toEqual([LEGACY_INDEX, LEGACY_INDEX, LEGACY_INDEX]);
    expectReleased(f);
  });

  it('preserves the actual file permissions', async () => {
    const f = fixture();
    chmodSync(f.path(KB), 0o640);
    expect((await f.migrate()).code).toBe(0);
    expect(statSync(f.path(KB)).mode & 0o777).toBe(0o640);
  });

  it('keeps its journal and writes if the branch changes at the same commit', async () => {
    const f = fixture();
    f.git('branch', 'other');
    const base = f.head();
    const result = await f.migrate({ cut: (point) => {
      if (point === 'after-write:1') f.git('symbolic-ref', 'HEAD', 'refs/heads/other');
    } });
    expect(result.line).toContain('failed (head moved)');
    expect(result.line).toContain(`kept: ${KB}`);
    expect(f.layers(KB)).toEqual([OKF, LEGACY, LEGACY]);
    expect(f.head()).toBe(base);
    expect(existsSync(f.path(JOURNAL))).toBe(true);
    expect(existsSync(f.path(LOCK))).toBe(false);
  });

  it('does not convert any target if a different journal replaces the published record', async () => {
    const f = fixture();
    const result = await f.migrate({ cut: (point) => {
      if (point !== 'after-journal') return;
      f.write('replacement', 'other journal\n');
      renameSync(f.path('replacement'), f.path(JOURNAL));
    } });
    expect(result.line).toContain('failed (journal changed)');
    expect(f.read(JOURNAL)).toBe('other journal\n');
    expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
    expect(f.layers(INDEX)).toEqual([LEGACY_INDEX, LEGACY_INDEX, LEGACY_INDEX]);
    expect(existsSync(f.path(LOCK))).toBe(false);
  });

  it('keeps a concurrent edit to a complete KB and restores the pending conversion', async () => {
    const f = fixture();
    const complete = KB.replace('/a/', '/b/');
    f.write(complete, OKF);
    f.git('add', '--', complete);
    f.git('commit', '-qm', 'complete KB');
    const base = f.head();
    const edit = OKF.replace('Body.', 'Work.');
    const result = await f.migrate({ cut: (point) => {
      if (point === 'before-commit') f.write(complete, edit);
    } });
    expect(result.line).toContain(`failed (target changed) — kept: ${complete}`);
    expect(f.head()).toBe(base);
    expect(f.layers(complete)).toEqual([edit, OKF, OKF]);
    expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
    expect(f.layers(INDEX)).toEqual([LEGACY_INDEX, LEGACY_INDEX, LEGACY_INDEX]);
    expectReleased(f);
  });

  it('does not remove a replaced lock or restore without it', async () => {
    const f = fixture();
    const holder = `${LOCK}/holder`;
    const result = await f.migrate({ cut: (point) => {
      if (point !== 'after-write:1') return;
      f.write('replacement', f.read(holder));
      renameSync(f.path('replacement'), f.path(holder));
    } });
    expect(result.line).toContain('failed (lock changed)');
    expect(result.line).toContain(`kept: ${KB}`);
    expect(f.layers(KB)).toEqual([OKF, LEGACY, LEGACY]);
    expect(existsSync(f.path(JOURNAL))).toBe(true);
    expect(existsSync(f.path(holder))).toBe(true);
  });

  it('makes equal trees from equal input and does not convert after a normal refresh', async () => {
    const a = fixture();
    const b = fixture();
    expect((await a.migrate()).code).toBe(0);
    expect((await b.migrate()).code).toBe(0);
    expect(a.git('rev-parse', 'HEAD^{tree}')).toBe(b.git('rev-parse', 'HEAD^{tree}'));
    a.write(KB, `${OKF}Refresh.\n`);
    a.git('commit', '-qam', 'refresh');
    const head = a.head();
    expect(await a.migrate()).toMatchObject({ code: 0, line: 'KB_MIGRATION: done (nothing to convert)' });
    expect(a.head()).toBe(head);
  });

  it.each(['before-journal', 'after-write:1', 'after-write:2'])('restores only its writes at cut %s', async (at) => {
    const f = fixture();
    const base = f.head();
    const result = await f.migrate({ cut: (point) => { if (point === at) throw new Error('cut'); } });
    expect(result).toMatchObject({ code: 1, line: expect.stringContaining('KB_MIGRATION: failed') });
    expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
    expect(f.layers(INDEX)).toEqual([LEGACY_INDEX, LEGACY_INDEX, LEGACY_INDEX]);
    expect(f.head()).toBe(base);
    expectReleased(f);
  });

  it('keeps a target if a user replaces its inode with the same bytes', async () => {
    const f = fixture();
    const result = await f.migrate({ cut: (point) => {
      if (point !== 'after-write:2') return;
      f.write('replacement', OKF);
      renameSync(f.path('replacement'), f.path(KB));
      throw new Error('cut');
    } });
    expect(result.line).toContain(`kept: ${KB}`);
    expect(f.layers(KB)).toEqual([OKF, LEGACY, LEGACY]);
    expect(f.layers(INDEX)).toEqual([LEGACY_INDEX, LEGACY_INDEX, LEGACY_INDEX]);
  });

  it.each(['bytes', 'mode', 'ancestor', 'stage'] as const)('keeps a target with a new %s and restores other paths', async (kind) => {
    const f = fixture();
    const result = await f.migrate({ cut: (point) => {
      if (point !== 'after-write:2') return;
      if (kind === 'bytes') f.write(KB, 'user bytes\n');
      if (kind === 'mode') chmodSync(f.path(KB), 0o755);
      if (kind === 'ancestor') {
        renameSync(dirname(f.path(KB)), f.path('kept'));
        symlinkSync(f.path('kept'), dirname(f.path(KB)));
      }
      if (kind === 'stage') f.git('add', '--', KB);
      throw new Error('cut');
    } });
    expect(result.line).toContain(`kept: ${KB}`);
    expect(f.layers(KB)).toEqual([kind === 'bytes' ? 'user bytes\n' : OKF, kind === 'stage' ? OKF : LEGACY, LEGACY]);
    expect(f.layers(INDEX)).toEqual([LEGACY_INDEX, LEGACY_INDEX, LEGACY_INDEX]);
  });

  it.each(['same-byte replacement', 'independent stage', 'replaced temp'] as const)('refuses %s before the first rename', async (change) => {
    const f = fixture();
    const result = await f.migrate({ cut: (point) => {
      if (point !== 'before-rename:1') return;
      if (change === 'same-byte replacement') {
        f.write('replacement', LEGACY);
        renameSync(f.path('replacement'), f.path(KB));
      } else if (change === 'independent stage') {
        f.write(KB, OKF);
        f.git('add', '--', KB);
        f.write(KB, LEGACY);
      } else {
        const dir = dirname(f.path(KB));
        const name = readdirSync(dir).find((file) => file.startsWith('.KNOWLEDGE.md.okf-tmp-'));
        if (!name) throw new Error('missing temp');
        f.write('replacement', OKF);
        renameSync(f.path('replacement'), join(dir, name));
      }
    } });
    expect(result.code).toBe(1);
    expect(result.line).toContain(`kept: ${KB}`);
    expect(f.layers(KB)).toEqual([LEGACY, change === 'independent stage' ? OKF : LEGACY, LEGACY]);
    expect(f.layers(INDEX)).toEqual([LEGACY_INDEX, LEGACY_INDEX, LEGACY_INDEX]);
  });

  it('restores the writes when a hook rejects the commit', async () => {
    const f = fixture();
    const base = f.head();
    f.hook('exit 1');
    expect(await f.migrate()).toMatchObject({ code: 1, line: expect.stringContaining('failed (commit or hook)') });
    expect(f.head()).toBe(base);
    expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
    expect(f.layers(INDEX)).toEqual([LEGACY_INDEX, LEGACY_INDEX, LEGACY_INDEX]);
    expectReleased(f);
  });

  it.each([0, 1] as const)('uses the exit status %i of a hook with more than 1 MiB of output', async (exit) => {
    const f = fixture();
    const base = f.head();
    f.hook(`awk 'BEGIN { for (i = 0; i < 32768; i++) print "0123456789012345678901234567890123456789" }'\nexit ${exit}`);
    const result = await f.migrate();
    if (exit === 0) {
      expect(result).toMatchObject({ code: 0, line: `KB_MIGRATION: done (2 files, commit ${f.head().slice(0, 12)})` });
      expect(f.git('show', '-s', '--format=%P')).toBe(`${base}\n`);
      expect(f.layers(KB)).toEqual([OKF, OKF, OKF]);
      expect(f.layers(INDEX)).toEqual([OKF_INDEX, OKF_INDEX, OKF_INDEX]);
    } else {
      expect(result).toMatchObject({ code: 1, line: 'KB_MIGRATION: failed (commit or hook) — kept: none' });
      expect(f.head()).toBe(base);
      expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
      expect(f.layers(INDEX)).toEqual([LEGACY_INDEX, LEGACY_INDEX, LEGACY_INDEX]);
    }
    expectReleased(f);
  });

  it('keeps a hook edit and never resets it', async () => {
    const f = fixture();
    f.hook(`printf 'hook edit\n' > '${KB}'\nexit 1`);
    const result = await f.migrate();
    expect(result.line).toContain(`kept: ${KB}`);
    expect(f.layers(KB)).toEqual(['hook edit\n', LEGACY, LEGACY]);
    expect(f.layers(INDEX)).toEqual([LEGACY_INDEX, LEGACY_INDEX, LEGACY_INDEX]);
  });

  it.each(['head unknown', 'head moved', 'commit mismatch'])('keeps paths and journal on %s', async (reason) => {
    const f = fixture();
    const base = f.head();
    let committed = false;
    const exec: Exec = (file, args, options) => {
      if (args.includes('commit') && args.includes('--only')) {
        const output = execFileSync(file, args, options);
        committed = true;
        if (reason === 'head moved') throw Object.assign(new Error('fixture'), { status: 1 });
        return output;
      }
      if (committed && reason === 'head unknown' && args.includes('HEAD^{commit}')) return Buffer.from('truncated');
      if (committed && reason === 'commit mismatch' && args.includes('diff-tree')) return Buffer.alloc(1024 * 1024 + 1);
      return execFileSync(file, args, options);
    };
    expect(await f.migrate({ exec })).toMatchObject({ code: 1, line: expect.stringContaining(`failed (${reason})`) });
    expect(f.head()).not.toBe(base);
    expect(f.layers(KB)).toEqual([OKF, OKF, OKF]);
    expect(f.layers(INDEX)).toEqual([OKF_INDEX, OKF_INDEX, OKF_INDEX]);
    expect(existsSync(f.path(JOURNAL))).toBe(true);
    expect(existsSync(f.path(LOCK))).toBe(false);
  });
});

it.each([
  ['before the first write', 'diff', 'KB_MIGRATION: skipped (error; the next write tries again)'],
  ['after a write', 'check-attr', 'KB_MIGRATION: failed (git proof; the next write tries again)'],
] as const)('says that the next write tries again if Git times out %s, and that write converts', async (_, command, status) => {
  const f = fixture();
  let armed = command === 'diff';
  const cut = (point: string) => { if (point === 'before-commit') armed = true; };
  const exec: Exec = (file, args, options) => {
    if (armed && file === 'git' && args[3] === command) {
      throw timeout();
    }
    return execFileSync(file, args, options);
  };
  const stopped = await f.migrate({ cut, exec });
  expect(stopped.line).toContain(status);
  expect((await f.migrate()).line).toContain('KB_MIGRATION: done (2 files');
  expect(f.layers(KB)).toEqual([OKF, OKF, OKF]);
});

const timeout = () => Object.assign(new Error('stopped'), { code: 'ETIMEDOUT', status: null, signal: 'SIGKILL' });

it.each(['--show-toplevel', '--git-path'])('says that the next write tries again if the first Git calls time out (%s)', async (flag) => {
  const f = fixture();
  const exec: Exec = (file, args, options) => {
    if (args.includes(flag)) throw timeout();
    return execFileSync(file, args, options);
  };
  expect((await f.migrate({ exec })).line).toBe('KB_MIGRATION: skipped (error; the next write tries again) — paths: none');
});

it('does not promise a retry after a stopped commit, which can leave a Git lock', async () => {
  const f = fixture();
  let stopped = false;
  const exec: Exec = (file, args, options) => {
    if (args.includes('commit')) stopped = true;
    if (stopped) throw timeout();
    return execFileSync(file, args, options);
  };
  expect((await f.migrate({ exec })).line).toContain('KB_MIGRATION: failed (head unknown) — kept:');
});

it('does not promise a retry if a lock from another machine stops the conversion', async () => {
  const f = fixture();
  let release = () => {};
  const held = new Promise<void>((done) => { release = done; });
  let locked = () => {};
  const ready = new Promise<void>((done) => { locked = done; });
  const owner = f.migrate({ identity: { ...testIdentity, hostname: 'other-host' },
    cut: async (point) => { if (point === 'after-lock') { locked(); await held; } } });
  await ready;
  const exec: Exec = (file, args, options) => {
    if (args.includes('ls-files')) throw timeout();
    return execFileSync(file, args, options);
  };
  expect((await f.migrate({ exec, identity: testIdentity })).line).toContain('KB_MIGRATION: skipped (lock held) — paths:');
  release();
  expect((await owner).code).toBe(0);
});
