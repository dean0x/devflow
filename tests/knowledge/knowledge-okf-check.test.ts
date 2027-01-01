import { execFileSync, spawnSync, type ExecFileSyncOptionsWithBufferEncoding } from 'node:child_process';
import {
  chmodSync, copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const assets = resolve(import.meta.dirname, '../../src/assets/scripts');
const requireScript = createRequire(import.meta.url);
const INDEX = '.devflow/features/index.md';
const KB = '.devflow/features/a/KNOWLEDGE.md';
const LOCK = '.git/devflow-knowledge.lock';
const JOURNAL = '.git/devflow-knowledge.journal';
const COMPLETE = '---\ntype: Feature Knowledge\ntitle: A\ndescription: About A.\n---\n';
const LEGACY = '---\nname: A\ndescription: About A.\n---\n';
const COMPLETE_INDEX = '---\nokf_version: "0.3"\n---\n';
const LEGACY_INDEX = '# Feature Knowledge\n\n- **a** — src/a — About A.\n';
const token = 'a'.repeat(32);
const boot = '12345678-1234-1234-1234-123456789abc';
const identity = { pid: 23, hostname: 'local', bootId: boot, namespace: 'pid:[12]', uid: process.getuid?.() };
const local = (pid = 42, host = 'local', bootId = boot, ns = 'pid:[12]') => `${pid} ${token} ${host} ${bootId} ${ns}\n`;
const ID = '1'.repeat(40);
const journal = (path = KB) => `devflow-knowledge-journal 1\ntoken ${token}\nbranch refs/heads/main\nbase ${ID}\nobject-format sha1\n100644 ${ID} ${'2'.repeat(40)} ${path}\n`;

const roots: string[] = [];
afterEach(() => {
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture(name = 'checkout', init = true) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-okf-check-')));
  roots.push(base);
  const home = join(base, 'home');
  const root = join(base, name);
  mkdirSync(home);
  mkdirSync(root);
  const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  if (init) git('init', '-q', '-b', 'main');
  const path = (name: string) => join(root, name);
  const write = (name: string, text: string | Buffer, mode = 0o644) => {
    const target = path(name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, { mode });
    chmodSync(target, mode);
  };
  const commit = (...paths: string[]) => {
    git('add', '--', ...paths);
    git('-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', 'commit', '-qm', 'fixture');
  };
  const tracked = (kb = LEGACY, index = LEGACY_INDEX) => {
    write(KB, kb);
    write(INDEX, index);
    commit(KB, INDEX);
  };
  const check = (slug = 'a', options: { cwd?: string; deps?: object } = {}) => {
    // Copy outside the checkout to exercise the default trust and CLI boundary.
    const script = join(home, 'knowledge-okf.cjs');
    if (!options.deps) install(script);
    if (options.deps) {
      const { main } = requireScript(join(assets, 'knowledge-okf.cjs')) as {
        main: (argv: string[], deps: object) => { code: number; line: string; notices?: string[] };
      };
      const { code, line, notices = [] } = main([process.execPath, script, 'check', slug], { cwd: options.cwd ?? root, env, ...options.deps });
      return { code, out: [...notices, line].join('\n') + '\n', err: '' };
    }
    return invoke(script, options.cwd ?? root, env, slug);
  };
  return { root, home, env, git, path, write, commit, tracked, check };
}

function install(script: string, format = true): void {
  const dir = dirname(script);
  mkdirSync(join(dir, 'lib'), { recursive: true });
  mkdirSync(join(dir, 'hooks/lib'), { recursive: true });
  copyFileSync(join(assets, 'knowledge-okf.cjs'), script);
  copyFileSync(join(assets, 'lib/project-config.cjs'), join(dir, 'lib/project-config.cjs'));
  for (const lib of ['tracked-areas.cjs', 'project-paths.cjs']) {
    copyFileSync(join(assets, 'hooks/lib', lib), join(dir, 'hooks/lib', lib));
  }
  if (format) copyFileSync(join(assets, 'lib/knowledge-format.cjs'), join(dir, 'lib/knowledge-format.cjs'));
}

function invoke(script: string, cwd: string, env: NodeJS.ProcessEnv, slug = 'a') {
  const run = spawnSync(process.execPath, [script, 'check', slug], { cwd, env, encoding: 'utf8', timeout: 5_000 });
  return { code: run.status, out: run.stdout, err: run.stderr };
}

function fixed(status: string, paths: string, code = 0, notice = '') {
  return { code, out: `${notice}KB_CHECK: ${status} — paths: ${paths}\n`, err: '' };
}

function dead(pid: number): void {
  if (pid === 42) throw Object.assign(new Error('fixture process ended'), { code: 'ESRCH' });
}

const proof = { identity, probePid: dead };

describe('OKF write-back check', () => {
  it('distinguishes absent, complete and tracked legacy knowledge', () => {
    const f = fixture();
    expect(f.check()).toEqual(fixed('ok (new)', `${KB}, ${INDEX}`));
    f.tracked(COMPLETE, COMPLETE_INDEX);
    expect(f.check()).toEqual(fixed('ok (existing)', `${KB}, ${INDEX}`));
    f.tracked();
    expect(f.check()).toEqual(fixed('migrate (2 files)', `${KB}, ${INDEX}`));
  });

  it('refuses a bad slug before path or Git use', () => {
    const f = fixture();
    expect(f.check('a\n')).toEqual(fixed('refused (bad slug)', 'none', 2));
  });

  it('allows ignored paths and a plain non-repo folder', () => {
    const ignored = fixture();
    ignored.write('.gitignore', '.devflow/\n');
    ignored.write(KB, LEGACY);
    ignored.write(INDEX, LEGACY_INDEX);
    expect(ignored.check()).toEqual(fixed('ok (existing)', `${KB}, ${INDEX}`));
    const plain = fixture('plain', false);
    plain.write(KB, LEGACY);
    expect(plain.check()).toEqual(fixed('ok (existing)', `${KB}, ${INDEX}`));
  });

  it('does not use the non-repo fallback if Git metadata is damaged', () => {
    const f = fixture('damaged', false);
    mkdirSync(f.path('.git'));
    expect(f.check()).toEqual(fixed('refused (error)', 'none', 1));
  });

  it('refuses tracked legacy knowledge on a detached HEAD', () => {
    const f = fixture();
    f.tracked();
    f.git('checkout', '--detach', '-q');
    expect(f.check()).toEqual(fixed('refused (cannot convert: detached HEAD)', `${KB}, ${INDEX}`, 2));
  });

  it.each(['disk KB', 'deleted KB', 'deleted index', 'dirty complete index', 'staged index', 'untracked index', 'mode KB'])(
    'refuses %s without changing HEAD, disk bytes or the Git index', (kind) => {
      const f = fixture();
      f.tracked();
      if (kind === 'disk KB') f.write(KB, COMPLETE);
      if (kind === 'deleted KB') unlinkSync(f.path(KB));
      if (kind === 'deleted index') unlinkSync(f.path(INDEX));
      if (kind === 'dirty complete index' || kind === 'staged index') f.write(INDEX, COMPLETE_INDEX);
      if (kind === 'staged index') f.git('add', '--', INDEX);
      if (kind === 'untracked index') {
        f.git('rm', '-q', '--', INDEX);
        f.git('-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', 'commit', '-qm', 'remove index');
        f.write(INDEX, COMPLETE_INDEX);
      }
      if (kind === 'mode KB') chmodSync(f.path(KB), 0o755);
      const read = (path: string) => kind === `deleted ${path === KB ? 'KB' : 'index'}` ? null : readFileSync(f.path(path));
      const state = () => [f.git('rev-parse', 'HEAD'), readFileSync(f.path('.git/index')), read(KB), read(INDEX)];
      const before = state();
      expect(f.check()).toEqual(fixed('refused (dirty)', kind.endsWith('KB') ? KB : INDEX, 2));
      expect(state()).toEqual(before);
    },
  );

  it('does not refresh the index when stat data is stale', () => {
    const f = fixture();
    f.tracked();
    utimesSync(f.path(KB), 1, 1);
    const before = readFileSync(f.path('.git/index'));
    expect(f.check()).toEqual(fixed('migrate (2 files)', `${KB}, ${INDEX}`));
    expect(readFileSync(f.path('.git/index'))).toEqual(before);
    expect(readFileSync(f.path(KB), 'utf8')).toBe(LEGACY);
  });

  it.each(['fixture', 'unspecified', 'unset'])('refuses the %s transform before invoking its clean command', (driver) => {
    const f = fixture();
    f.tracked();
    f.write('.gitattributes', `${KB} filter=${driver}\n`);
    f.git('config', `filter.${driver}.clean`, 'false');
    f.git('config', `filter.${driver}.required`, 'true');
    expect(f.check()).toEqual(fixed('refused (unsupported git transform)', KB, 2));
  });

  it('checks transforms on the requested KB even before its folder exists', () => {
    const f = fixture();
    f.write('.gitattributes', `${KB} filter=fixture\n`);
    expect(f.check()).toEqual(fixed('refused (unsupported git transform)', KB, 2));
    expect(f.check('b')).toEqual(fixed('ok (new)', `${KB.replace('/a/', '/b/')}, ${INDEX}`));
  });

  const lineEndings: [string, { attributes?: string; autocrlf?: string }][] = [
    ['text=auto eol=lf', { attributes: '* text=auto eol=lf\n' }],
    ['text=auto', { attributes: '* text=auto\n' }],
    ['eol=crlf', { attributes: '* text eol=crlf\n' }],
    ['-text', { attributes: '* -text\n' }],
    ['autocrlf=true', { autocrlf: 'true' }],
    ['autocrlf=input', { autocrlf: 'input' }],
  ];
  const applyRule = (f: ReturnType<typeof fixture>, rule: { attributes?: string; autocrlf?: string }) => {
    if (rule.attributes) f.write('.gitattributes', rule.attributes);
    if (rule.autocrlf) f.git('config', 'core.autocrlf', rule.autocrlf);
  };

  it.each(lineEndings)('allows LF knowledge with only the line-ending rule %s', (_name, rule) => {
    const f = fixture();
    applyRule(f, rule);
    expect(f.check()).toEqual(fixed('ok (new)', `${KB}, ${INDEX}`));
    f.tracked(COMPLETE, COMPLETE_INDEX);
    expect(f.check()).toEqual(fixed('ok (existing)', `${KB}, ${INDEX}`));
  });

  it.each(lineEndings)('refuses a CRLF file with the line-ending rule %s', (_name, rule) => {
    const f = fixture();
    f.tracked(COMPLETE.replaceAll('\n', '\r\n'), COMPLETE_INDEX);
    expect(f.check()).toEqual(fixed('ok (existing)', `${KB}, ${INDEX}`));
    applyRule(f, rule);
    expect(f.check()).toEqual(fixed('refused (unsupported git transform)', KB, 2));
  });

  it.each(['filter=fixture', 'ident', 'working-tree-encoding=UTF-16'])('refuses %s next to a line-ending rule', (attribute) => {
    const f = fixture();
    f.tracked(COMPLETE, COMPLETE_INDEX);
    f.write('.gitattributes', `* text=auto eol=lf\n${KB} ${attribute}\n`);
    f.git('config', 'core.autocrlf', 'input');
    expect(f.check()).toEqual(fixed('refused (unsupported git transform)', KB, 2));
  });

  it('refuses a core.autocrlf value that Git accepts and the check does not know', () => {
    const f = fixture();
    f.git('config', 'core.autocrlf', '2');
    expect(f.check()).toEqual(fixed('refused (error)', 'none', 1));
  });

  it.each(['--batch-check', '--batch'])('rejects a truncated blob proof from %s', (phase) => {
    const f = fixture();
    f.tracked();
    const exec = (cmd: string, args: string[], opts: ExecFileSyncOptionsWithBufferEncoding) => {
      const bytes = execFileSync(cmd, args, opts);
      return args.includes(phase) ? bytes.subarray(0, -1) : bytes;
    };
    expect(f.check('a', { deps: { exec } })).toEqual(fixed('refused (error)', 'none', 1));
  });

  it('refuses a truncated Git record instead of accepting incomplete evidence', () => {
    const f = fixture();
    f.tracked();
    const exec = (cmd: string, args: string[], opts: ExecFileSyncOptionsWithBufferEncoding) => {
      const bytes = execFileSync(cmd, args, opts);
      return args.includes('check-attr') ? bytes.subarray(0, -1) : bytes;
    };
    expect(f.check('a', { deps: { exec } })).toEqual(fixed('refused (error)', 'none', 1));
  });

  it('refuses unconvertible tracked KBs and does not follow a link in later prose', () => {
    const f = fixture();
    f.tracked('not frontmatter');
    expect(f.check()).toEqual(fixed('refused (unconvertible)', KB, 2));
    // A first entry before the heading would reject the index.
    f.tracked(COMPLETE, COMPLETE_INDEX + '* [bad](../x) - prose [good](a/KNOWLEDGE.md)\n# Feature Knowledge\n');
    expect(f.check()).toEqual(fixed('ok (existing)', `${KB}, ${INDEX}`));
  });

  it('counts ungated folder names without passing them to Git or emitting them', () => {
    const f = fixture();
    f.tracked();
    const hostile = ['a b', '$(inert)', "a'b", '[glob]', 'Upper', 'x'.repeat(51)];
    for (const name of hostile) f.write(`.devflow/features/${name}/KNOWLEDGE.md`, LEGACY);
    f.commit('.devflow/features');
    const exec = (cmd: string, args: string[], opts: ExecFileSyncOptionsWithBufferEncoding) => {
      for (const name of hostile) expect(args.some((arg) => arg.includes(name))).toBe(false);
      return execFileSync(cmd, args, opts);
    };
    expect(f.check('a', { deps: { exec } })).toEqual(fixed('migrate (2 files)', `${KB}, ${INDEX}`));
    const { inventory } = requireScript(join(assets, 'knowledge-okf.cjs')) as { inventory: (root: string) => unknown };
    expect(inventory(f.root)).toMatchObject({ ok: true, skipped: { slug: hostile.length } });
  });

  it('uses the canonical linked worktree, refuses a subdirectory, and does not print a hostile root', () => {
    const f = fixture();
    f.tracked();
    const linked = join(f.home, 'linked');
    f.git('worktree', 'add', '-qb', 'linked', linked);
    expect(f.check('a', { cwd: linked })).toEqual(fixed('migrate (2 files)', `${KB}, ${INDEX}`));
    expect(f.check('a', { cwd: dirname(join(linked, KB)) })).toEqual(fixed('refused (root mismatch)', 'none', 2));
    const hostile = fixture('literal $(inert) [root]');
    expect(hostile.check()).toEqual(fixed('ok (new)', `${KB}, ${INDEX}`));
  });

  it('fails closed when the installed format is missing or the helper is in the checkout', () => {
    const f = fixture();
    const absent = join(f.home, 'missing', 'knowledge-okf.cjs');
    const untrusted = f.path('misplaced/knowledge-okf.cjs');
    install(absent, false);
    install(untrusted, false);
    expect(invoke(absent, f.root, f.env)).toEqual(fixed('refused (error)', 'none', 1));
    expect(invoke(untrusted, f.root, f.env)).toEqual(fixed('refused (untrusted helper)', 'none', 2));
  });
});

describe('checked paths', () => {
  it.each(['.devflow', '.devflow/features', '.devflow/features/a', KB, INDEX])('refuses a link at %s', (name) => {
    const f = fixture();
    mkdirSync(dirname(f.path(name)), { recursive: true });
    symlinkSync(join(f.home, 'absent'), f.path(name));
    expect(f.check().out).toContain('KB_CHECK: refused (unsafe path)');
  });

  it.each(['directory', 'FIFO', 'hard link'])('refuses a KB that is a %s', (kind) => {
    const f = fixture();
    mkdirSync(dirname(f.path(KB)), { recursive: true });
    if (kind === 'directory') mkdirSync(f.path(KB));
    if (kind === 'FIFO') execFileSync('mkfifo', [f.path(KB)], { env: f.env });
    if (kind === 'hard link') {
      f.write('source', LEGACY);
      linkSync(f.path('source'), f.path(KB));
    }
    expect(f.check()).toEqual(fixed('refused (unsafe path)', KB, 2));
  });

  it('refuses an ancestor replacement between Git reads even if the bytes stay equal', () => {
    const f = fixture();
    f.tracked();
    const exec = (cmd: string, args: string[], opts: ExecFileSyncOptionsWithBufferEncoding) => {
      if (args.includes('ls-files')) {
        renameSync(dirname(f.path(KB)), f.path('saved'));
        f.write(KB, LEGACY);
      }
      return execFileSync(cmd, args, opts);
    };
    expect(f.check('a', { deps: { exec } }).out).toContain('KB_CHECK: refused (unsafe path)');
    expect(readFileSync(f.path('saved/KNOWLEDGE.md'), 'utf8')).toBe(LEGACY);
    expect(readFileSync(f.path(KB), 'utf8')).toBe(LEGACY);
  });
});

describe('lock and recovery journal', () => {
  it.each([1, 4_000_000_000])('removes a dead owner and preserves a live owner with file time %s', (time) => {
    const f = fixture();
    const holder = `${LOCK}/holder`;
    f.write(holder, local(), 0o600);
    chmodSync(f.path(LOCK), 0o700);
    utimesSync(f.path(holder), time, time);
    const check = () => f.check('a', { deps: proof });
    expect(check()).toEqual(fixed('ok (new)', `${KB}, ${INDEX}`, 0, 'KB_LOCK: removed (owner ended)\n'));
    f.write(holder, local(43), 0o600);
    chmodSync(f.path(LOCK), 0o700);
    utimesSync(f.path(holder), time, time);
    expect(check()).toEqual(fixed('refused (lock held)', LOCK, 2));
    expect(readFileSync(f.path(holder), 'utf8')).toBe(local(43));
  });

  it.each(['live', 'host', 'namespace', 'foreign', 'damaged', 'missing', 'extra', 'linked', 'live claim'])(
    'keeps an unproved lock: %s', (kind) => {
      const f = fixture();
      const holder = `${LOCK}/holder`;
      f.write(holder, local(), 0o600);
      chmodSync(f.path(LOCK), 0o700);
      if (kind === 'live') f.write(holder, local(43), 0o600);
      if (kind === 'host') f.write(holder, local(42, 'elsewhere'), 0o600);
      if (kind === 'namespace') f.write(holder, local(42, 'local', boot, 'pid:[13]'), 0o600);
      if (kind === 'damaged') f.write(holder, `${local()}extra`, 0o600);
      if (kind === 'missing' || kind === 'extra') f.write(`${LOCK}/extra`, '', 0o600);
      if (kind === 'missing' || kind === 'linked') unlinkSync(f.path(holder));
      if (kind === 'linked') symlinkSync(f.path('other-holder'), f.path(holder));
      if (kind === 'live claim') f.write(`${LOCK}/break-${token}`, local(43).replace(token, 'b'.repeat(32)), 0o600);
      const deps = kind === 'foreign' ? { ...proof, identity: { ...identity, uid: (identity.uid ?? 0) + 1 } } : proof;
      expect(f.check('a', { deps })).toEqual(fixed('refused (lock held)', LOCK, 2));
    },
  );

  it('recovers a dead claim published before the owner file moved', () => {
    const f = fixture();
    const nextToken = 'b'.repeat(32);
    const staged = `${LOCK}.new-${nextToken}`;
    f.write(`${LOCK}/holder`, local(), 0o600);
    f.write(`${staged}/holder`, local().replace(token, nextToken), 0o600);
    chmodSync(f.path(LOCK), 0o700);
    chmodSync(f.path(staged), 0o700);
    linkSync(f.path(`${staged}/holder`), f.path(`${LOCK}/break-${token}`));
    expect(f.check('a', { deps: proof })).toEqual(fixed('ok (new)', `${KB}, ${INDEX}`, 0, 'KB_LOCK: removed (owner ended)\n'));
    expect(() => readFileSync(f.path(`${staged}/holder`))).toThrow(/ENOENT/);
  });

  it('uses a known changed boot ID even if the PID is live, but not an unknown boot ID', () => {
    const f = fixture();
    const holder = `${LOCK}/holder`;
    f.write(holder, local(43, 'local', 'unknown'), 0o600);
    chmodSync(f.path(LOCK), 0o700);
    expect(f.check('a', { deps: proof })).toEqual(fixed('refused (lock held)', LOCK, 2));
    f.write(holder, local(43, 'local', boot.replace(/^1/, '2')), 0o600);
    expect(f.check('a', { deps: proof })).toEqual(fixed('ok (new)', `${KB}, ${INDEX}`, 0, 'KB_LOCK: removed (owner ended)\n'));
  });

  it.each(['lock', 'journal'])('does not grant a write if a %s appears during the Git proof', (kind) => {
    const f = fixture();
    f.tracked(COMPLETE, COMPLETE_INDEX);
    const exec = (cmd: string, args: string[], opts: ExecFileSyncOptionsWithBufferEncoding) => {
      const bytes = execFileSync(cmd, args, opts);
      if (args.includes('--batch')) {
        if (kind === 'journal') f.write(JOURNAL, journal(), 0o600);
        else f.write(`${LOCK}/holder`, local(43), 0o600);
      }
      return bytes;
    };
    const expected = kind === 'journal' ? fixed('migrate (recovery)', JOURNAL) : fixed('refused (lock held)', LOCK, 2);
    expect(f.check('a', { deps: { ...proof, exec } })).toEqual(expected);
  });

  it('detects a valid journal before the dirty gate, but never before a live lock', () => {
    const f = fixture();
    f.tracked();
    f.write(KB, COMPLETE);
    f.write(JOURNAL, journal(), 0o600);
    expect(f.check()).toEqual(fixed('migrate (recovery)', JOURNAL));
    f.write(`${LOCK}/holder`, local(43), 0o600);
    chmodSync(f.path(LOCK), 0o700);
    expect(f.check('a', { deps: proof })).toEqual(fixed('refused (lock held)', LOCK, 2));
    expect(readFileSync(f.path(JOURNAL), 'utf8')).toBe(journal());
    expect(readFileSync(f.path(KB), 'utf8')).toBe(COMPLETE);
  });

  it.each(['damaged', 'foreign', 'linked', 'oversized', 'group writable', 'ungated', 'duplicate', 'hard link'])(
    'preserves an invalid journal: %s', (kind) => {
      const f = fixture();
      let text = journal();
      if (kind === 'damaged') text = text.replace('version', '') + 'extra\n';
      if (kind === 'oversized') text = 'x'.repeat(256 * 1024 + 1);
      if (kind === 'ungated') text = journal('.devflow/features/../KNOWLEDGE.md');
      if (kind === 'duplicate') text += text.split('\n')[5] + '\n';
      f.write(JOURNAL, text, kind === 'group writable' ? 0o660 : 0o600);
      if (kind === 'linked') {
        renameSync(f.path(JOURNAL), f.path('journal-backup'));
        symlinkSync(f.path('journal-backup'), f.path(JOURNAL));
      }
      if (kind === 'hard link') linkSync(f.path(JOURNAL), f.path('journal-backup'));
      const deps = kind === 'foreign' ? { ...proof, identity: { ...identity, uid: (identity.uid ?? 0) + 1 } } : proof;
      expect(f.check('a', { deps })).toEqual(fixed('refused (journal)', JOURNAL, 2));
      expect(readFileSync(f.path(JOURNAL), 'utf8')).toBe(text);
    },
  );
});
