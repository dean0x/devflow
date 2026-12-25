import { execFileSync, spawn, type ChildProcess, type ExecFileSyncOptionsWithBufferEncoding } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const helper = resolve(import.meta.dirname, '../../src/assets/scripts/knowledge-okf.cjs');
const KB = '.devflow/features/a/KNOWLEDGE.md';
const INDEX = '.devflow/features/index.md';
const JOURNAL = '.git/devflow-knowledge.journal';
const LOCK = '.git/devflow-knowledge.lock';
const LEGACY = '---\nname: A\ndescription: A.\n---\n';
const OKF = '---\ntype: Feature Knowledge\ntitle: A\ndescription: A.\n---\n';
const LEGACY_INDEX = '# Feature Knowledge\n\n- **a** — area — A.\n';
const token = '1'.repeat(32);
const message = 'docs(knowledge): store feature knowledge in the Open Knowledge Format';
const roots: string[] = [];
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

type Exec = (file: string, args: string[], options: ExecFileSyncOptionsWithBufferEncoding) => Buffer;
type Result = { code: number; line: string; notices: string[] };
const { main } = createRequire(import.meta.url)(helper) as {
  main: (argv: string[], deps: object) => Result | Promise<Result>;
};

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-okf-recovery-')));
  roots.push(dir);
  const home = join(dir, 'home');
  const root = join(dir, 'repo');
  mkdirSync(home);
  mkdirSync(root);
  const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
  const path = (name: string) => join(root, name);
  const write = (name: string, text: string, mode = 0o644) => {
    mkdirSync(dirname(path(name)), { recursive: true });
    writeFileSync(path(name), text, { mode });
    chmodSync(path(name), mode);
  };
  const read = (name: string) => readFileSync(path(name), 'utf8');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  const head = () => git('rev-parse', 'HEAD').trim();
  const layers = (name: string) => [read(name), git('show', `:${name}`), git('show', `HEAD:${name}`)];
  const migrate = (deps: { cut?: (point: string) => void; exec?: Exec } = {}) =>
    main([process.execPath, helper, 'migrate'], { cwd: root, env, ...deps });
  const check = () => main([process.execPath, helper, 'check', 'a'], { cwd: root, env });
  git('init', '-q', '-b', 'main');
  write(KB, LEGACY);
  write(INDEX, LEGACY_INDEX);
  write('unrelated', 'base\n');
  git('add', '--', KB, INDEX, 'unrelated');
  git('commit', '-qm', 'base');
  return { root, env, path, write, read, git, head, layers, migrate, check, base: head() };
}

type Fixture = ReturnType<typeof fixture>;

// Allow for a macOS stall at Node startup. The test reserves one phase for other work.
const CUT_PHASE_MS = 8_000;
const cutTestTimeout = (cycles: number) => (3 * cycles + 1) * CUT_PHASE_MS;

async function waitForChild<T>(event: Promise<T>, failure: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(failure)), CUT_PHASE_MS);
  });
  try {
    return await Promise.race([event, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

// Bound the wait for ready, exit, and close after a kill on failure.
async function atCut(f: Fixture, point: string, act: (child: ChildProcess) => void | Promise<void>) {
  const script = join(f.env.HOME, 'cut.cjs');
  writeFileSync(script, `const { main } = require(${JSON.stringify(helper)});
const at = process.argv[2];
const release = new Promise(resolve => process.on('message', resolve));
Promise.resolve(main([process.execPath, ${JSON.stringify(helper)}, 'migrate'], {
  cut: async (point) => { if (point === at) { process.send(point); await release; } },
})).then(result => { process.send(result, () => process.disconnect()); process.exitCode = result.code; });
`);
  const child = spawn(process.execPath, [script, point], { cwd: f.root, env: f.env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  let result: unknown;
  child.on('message', (message) => { result = message; });
  const closed = new Promise<{ signal: NodeJS.Signals | null; code: number | null }>((done) => {
    child.once('close', (code, signal) => done({ code, signal }));
  });
  const ready = new Promise<void>((done, reject) => {
    child.once('message', (message) => message === point ? done() : reject(new Error(`No cut: ${JSON.stringify(message)}`)));
    child.once('error', reject);
    void closed.then(() => reject(new Error(`Child closed before ${point}`)));
  });
  try {
    await waitForChild(ready, `No cut: ${point}`);
    await act(child);
    const exit = await waitForChild(closed, `Child did not close after ${point}`);
    return { ...exit, result };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await waitForChild(closed, `Child did not close during cleanup at ${point}`);
  }
}

async function killAt(f: Fixture, cut: string) {
  const result = await atCut(f, cut, (child) => { expect(child.kill('SIGKILL')).toBe(true); });
  expect(result.signal).toBe('SIGKILL');
}

function journal(f: Fixture, before: string, after: string) {
  return `devflow-knowledge-journal 1\ntoken ${token}\nbranch refs/heads/main\nbase ${f.base}\nobject-format sha1\n100644 ${before} ${after} ${KB}\n`;
}

it('publishes a fixed-field journal before any target write and removes it after proof', async () => {
  const f = fixture();
  const cuts: string[] = [];
  expect((await f.migrate({ cut: (point) => {
    if (point === 'before-journal') expect(existsSync(f.path(JOURNAL))).toBe(false);
    if (point === 'after-journal') {
      expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
      expect(f.layers(INDEX)).toEqual([LEGACY_INDEX, LEGACY_INDEX, LEGACY_INDEX]);
      expect(f.read(JOURNAL).split('\n')).toEqual([
        'devflow-knowledge-journal 1', expect.stringMatching(/^token [a-f0-9]{32}$/), 'branch refs/heads/main',
        `base ${f.base}`, 'object-format sha1', expect.stringMatching(/^100644 [a-f0-9 ]{81} \.devflow\/features\/a\/KNOWLEDGE\.md$/),
        expect.stringMatching(/^100644 [a-f0-9 ]{81} \.devflow\/features\/index\.md$/), '',
      ]);
      expect(readdirSync(dirname(f.path(KB)))).toEqual(['KNOWLEDGE.md']);
    }
    if (point.endsWith('-journal')) cuts.push(point);
  } })).code).toBe(0);
  expect(cuts).toEqual(['before-journal', 'after-journal']);
  expect(existsSync(f.path(JOURNAL))).toBe(false);
});

it('clears a killed run before the journal with no file change', async () => {
  const f = fixture();
  await killAt(f, 'before-journal');
  expect(existsSync(f.path(JOURNAL))).toBe(false);
  expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
  expect((await f.migrate()).code).toBe(0);
}, cutTestTimeout(1)); // 629 ms alone.

it('undoes a killed rename and converts in one commit', async () => {
  const f = fixture();
  await killAt(f, 'after-write:1');
  expect(f.layers(KB)).toEqual([OKF, LEGACY, LEGACY]);
  expect((await f.check()).line).toContain('migrate (recovery)');
  const result = await f.migrate();
  expect(result.notices).toContain('KB_RECOVERY: done (1 undone, 0 finished) — kept: none');
  expect(result.code).toBe(0);
  expect(f.layers(KB)).toEqual([OKF, OKF, OKF]);
  expect(f.git('rev-list', '--count', `${f.base}..HEAD`).trim()).toBe('1');
  expect(existsSync(f.path(JOURNAL))).toBe(false);
}, cutTestTimeout(1)); // 870 ms alone.

it('checks and converts a large bundle after recovery, and sends no large input to Git', async () => {
  const f = fixture();
  // Distinct blobs matter: the Git batch deduplicates by object ID.
  const large = ['b', 'c', 'd', 'e', 'f'].map(slug => KB.replace('/a/', `/${slug}/`));
  const body = 'x'.repeat(220 * 1024);
  for (const name of large) f.write(name, LEGACY + name + body);
  f.git('add', '--', ...large);
  f.git('commit', '-qm', 'large bundle');
  const start = f.head();
  expect((await f.check()).line).toContain('migrate (7 files)');
  await killAt(f, 'after-write:2');
  let largestInput = 0;
  const exec: Exec = (file, args, options) => {
    // On macOS, Git can stop on a standard input of more than 64 KB.
    largestInput = Math.max(largestInput, options.input?.length ?? 0);
    return execFileSync(file, args, options);
  };
  const result = await f.migrate({ exec });
  const output = [...result.notices, result.line].join('\n');
  expect(result.code, output).toBe(0);
  expect(result.notices, output).toContain('KB_RECOVERY: done (2 undone, 0 finished) — kept: none');
  expect(largestInput).toBeLessThan(64 * 1024);
  expect(f.git('rev-list', '--count', `${start}..HEAD`).trim()).toBe('1');
  expect((await f.check()).line).toContain('ok (existing)');
  for (const name of large) expect(f.read(name)).toBe(OKF + name + body);
  // 1,660 ms alone. Allow a 30 s Git child to report a proof failure.
}, cutTestTimeout(1) + 30_000);

function prepareRecovery(f: Fixture, state: 'disk-before' | 'undo' | 'finish') {
  const before = f.git('rev-parse', `HEAD:${KB}`).trim();
  f.write(KB, OKF);
  const after = f.git('hash-object', '--no-filters', KB).trim();
  if (state === 'disk-before') f.write(KB, LEGACY);
  if (state === 'finish') {
    f.git('commit', '--only', '-qm', message, '--', KB);
    f.git('update-index', '--cacheinfo', `100644,${before},${KB}`);
  }
  const bytes = journal(f, before, after);
  f.write(JOURNAL, bytes, 0o600);
  return bytes;
}

it.each([
  ['recovery-base', 'disk-before', 'rev-parse', '--show-object-format', 1],
  ['before-tree', 'disk-before', 'ls-tree', '-z', 1],
  ['before-blobs', 'disk-before', 'cat-file', '--batch-check', 1],
  ['before-blobs', 'disk-before', 'cat-file', '--batch', 1],
  ['recovery-index', 'disk-before', 'ls-files', '-s', 1],
  ['recovery-head-tree', 'disk-before', 'ls-tree', '-z', 2],
  ['commit-header', 'finish', 'show', '-s', 1],
  ['commit-diff', 'finish', 'diff-tree', '-r', 1],
  ['undo-ls-files', 'undo', 'ls-files', '-s', 2],
  ['finish-ls-files', 'finish', 'ls-files', '-s', 2],
  ['finish-update-index', 'finish', 'update-index', '--index-info', 1],
  ['finish-index-proof', 'finish', 'ls-files', '-s', 3],
] as const)('reports proof site %s in %s recovery when %s %s fails on call %i', async (site, state, command, flag, occurrence) => {
  const f = fixture();
  const bytes = prepareRecovery(f, state);
  const head = f.head();
  const layers = f.layers(KB);
  let calls = 0;
  const exec: Exec = (file, args, options) => {
    if (file === 'git' && args[3] === command && args.includes(flag) && ++calls === occurrence) {
      throw Object.assign(new Error(`unexpected diagnostic: ${f.root}`), {
        code: 'ETIMEDOUT', status: null, signal: 'SIGKILL', stderr: Buffer.from(OKF),
      });
    }
    return execFileSync(file, args, options);
  };
  const result = await f.migrate({ exec });
  expect(calls).toBeGreaterThanOrEqual(occurrence);
  expect(result.notices.filter(line => line.startsWith('KB_RECOVERY:'))).toEqual([
    `KB_RECOVERY: failed (git proof; site=${site}; git=${command}; timeout=yes; exit=none; signal=SIGKILL)`,
  ]);
  // A stopped update-index can leave a Git lock that a person must remove.
  const retry = command === 'update-index' ? '' : '; the next write tries again';
  expect(result.line).toContain(`KB_MIGRATION: failed (recovery${retry})`);
  expect(f.head()).toBe(head);
  expect(f.layers(KB)).toEqual(site === 'finish-index-proof' ? [OKF, OKF, OKF] : layers);
  expect(f.read(JOURNAL)).toBe(bytes);
  expect(existsSync(f.path(LOCK))).toBe(false);
});

it('reports a timeout when Node stops a proof child at its time limit', async () => {
  const f = fixture();
  prepareRecovery(f, 'disk-before');
  const exec: Exec = (file, args, options) => {
    if (file === 'git' && args[3] === 'ls-tree') {
      return execFileSync('/bin/sleep', ['5'], { ...options, timeout: 50 });
    }
    return execFileSync(file, args, options);
  };
  const result = await f.migrate({ exec });
  expect(result.notices).toContain(
    'KB_RECOVERY: failed (git proof; site=before-tree; git=ls-tree; timeout=yes; exit=none; signal=SIGKILL)',
  );
});

it('keeps edits that match a journal record but not the actual conversion', async () => {
  const f = fixture();
  const before = f.git('rev-parse', `HEAD:${KB}`).trim();
  const user = `${LEGACY}Local edit.\n`;
  f.write(KB, user);
  const after = f.git('hash-object', '--no-filters', KB).trim();
  const bytes = journal(f, before, after);
  f.write(JOURNAL, bytes, 0o600);
  const result = await f.migrate();
  expect(result.notices).toContain('KB_RECOVERY: failed (git proof; site=hash-after)');
  expect(result.line).toContain('KB_MIGRATION: failed (recovery)');
  expect(f.layers(KB)).toEqual([user, LEGACY, LEGACY]);
  expect(f.head()).toBe(f.base);
  expect(f.read(JOURNAL)).toBe(bytes);
});

it('removes a journal after a kill following commit verification without a second commit', async () => {
  const f = fixture();
  await killAt(f, 'before-journal-removal');
  const committed = f.head();
  expect(committed).not.toBe(f.base);
  const result = await f.migrate();
  expect(result.notices).toContain('KB_RECOVERY: done (0 undone, 0 finished) — kept: none');
  expect(result.line).toBe('KB_MIGRATION: done (nothing to convert)');
  expect(f.head()).toBe(committed);
  expect(existsSync(f.path(JOURNAL))).toBe(false);
}, cutTestTimeout(1)); // 742 ms alone.

it.each([true, false])('finishes stale index entries only for a proved commit (%s)', async (proved) => {
  const f = fixture();
  const before = f.git('rev-parse', `HEAD:${KB}`).trim();
  f.write(KB, OKF);
  f.git('commit', '--only', '-qm', proved ? message : 'another commit', '--', KB);
  const after = f.git('rev-parse', `HEAD:${KB}`).trim();
  f.git('update-index', '--cacheinfo', `100644,${before},${KB}`);
  f.write('unrelated', 'staged\n');
  f.git('add', '--', 'unrelated');
  f.write(JOURNAL, journal(f, before, after), 0o600);
  const result = await f.migrate({ cut: (point) => { if (point === 'before-journal') throw new Error('stop fresh conversion'); } });
  expect(result.notices).toContain(`KB_RECOVERY: done (0 undone, ${Number(proved)} finished) — kept: ${proved ? 'none' : KB}`);
  expect(f.layers(KB)).toEqual([OKF, proved ? OKF : LEGACY, OKF]);
  expect(f.layers('unrelated')).toEqual(['staged\n', 'staged\n', 'base\n']);
  expect(existsSync(f.path(JOURNAL))).toBe(false);
});

it('finishes many index entries in calls of less than 64 KB', async () => {
  const f = fixture();
  const names = Array.from({ length: 300 }, (_, i) => KB.replace('/a/', `/${'s'.repeat(46)}-${String(i).padStart(3, '0')}/`));
  for (const name of names) f.write(name, LEGACY);
  f.git('add', '--', '.devflow');
  f.git('commit', '-qm', 'many files');
  const base = f.head();
  const before = f.git('rev-parse', `HEAD:${KB}`).trim();
  for (const name of names) f.write(name, OKF);
  f.git('commit', '-qam', message);
  const after = f.git('rev-parse', `HEAD:${names[0]}`).trim();
  f.git('read-tree', base);
  f.write(JOURNAL, [`devflow-knowledge-journal 1\ntoken ${token}\nbranch refs/heads/main\nbase ${base}\nobject-format sha1`,
    ...names.map((name) => `100644 ${before} ${after} ${name}`), ''].join('\n'), 0o600);
  const inputs: number[] = [];
  const exec: Exec = (file, args, options) => {
    if (args.includes('update-index')) inputs.push(options.input?.length ?? 0);
    return execFileSync(file, args, options);
  };
  const result = await f.migrate({ exec, cut: (point) => { if (point === 'before-journal') throw new Error('stop fresh conversion'); } });
  expect(result.notices).toContain('KB_RECOVERY: done (0 undone, 300 finished) — kept: none');
  expect(inputs).toHaveLength(2);
  expect(Math.max(...inputs)).toBeLessThan(64 * 1024);
  expect(f.git('diff', '--cached', '--name-only')).toBe('');
}, cutTestTimeout(1));

it.each(['disk', 'stage', 'HEAD'] as const)('keeps changes to the %s layer after a kill', async (changed) => {
  const f = fixture();
  await killAt(f, 'after-write:1');
  if (changed === 'disk') f.write(KB, 'user\n');
  if (changed === 'stage') f.git('add', '--', KB);
  if (changed === 'HEAD') {
    f.write(KB, `${LEGACY}revised\n`);
    f.git('commit', '--only', '-qm', 'other writer', '--', KB);
    f.write(KB, OKF);
  }
  const before = f.layers(KB);
  const result = await f.migrate();
  expect(result.notices).toContain(`KB_RECOVERY: done (0 undone, 0 finished) — kept: ${KB}`);
  expect(result.line).toContain('skipped (dirty)');
  expect(f.layers(KB)).toEqual(before);
  expect((await f.check()).line).toContain('refused (dirty)');
  expect(existsSync(f.path(JOURNAL))).toBe(false);
}, cutTestTimeout(1)); // Disk, stage and HEAD arms: 637, 559 and 613 ms alone.

it('cleans only bounded owned temps with a byte prefix or exact journal temp name', async () => {
  const f = fixture();
  await killAt(f, 'after-write:1');
  const runToken = f.read(JOURNAL).split('\n')[1]?.slice(6);
  const good = `${dirname(KB)}/.KNOWLEDGE.md.okf-tmp-${runToken}`;
  const bad = `${dirname(INDEX)}/.index.md.okf-tmp-${runToken}`;
  const other = `${dirname(KB)}/.KNOWLEDGE.md.okf-tmp-${token}`;
  const journalTemp = `${JOURNAL}.new-${runToken}`;
  f.write(good, LEGACY.slice(0, 10));
  f.write(bad, 'unrelated\n');
  f.write(other, OKF);
  f.write(journalTemp, 'partial', 0o600);
  const result = await f.migrate();
  expect(result.code).toBe(0);
  expect(result.notices).toContain('KB_RECOVERY_TEMPS: kept (2)');
  expect([good, journalTemp].map((file) => existsSync(f.path(file)))).toEqual([false, false]);
  expect([bad, other].map(f.read)).toEqual(['unrelated\n', OKF]);
}, cutTestTimeout(1)); // 821 ms alone.

it('can repeat a killed recovery and reaches the same tree', async () => {
  const f = fixture();
  const direct = fixture();
  await killAt(f, 'after-write:2');
  await killAt(f, 'after-recovery-undo');
  expect(existsSync(f.path(JOURNAL))).toBe(true);
  expect((await f.migrate()).code).toBe(0);
  expect((await direct.migrate()).code).toBe(0);
  expect(f.git('rev-parse', 'HEAD^{tree}')).toBe(direct.git('rev-parse', 'HEAD^{tree}'));
}, cutTestTimeout(2)); // 1,507 ms alone.

it('undoes its writes on detached HEAD before it skips a new conversion', async () => {
  const f = fixture();
  await killAt(f, 'after-write:1');
  f.git('update-ref', '--no-deref', 'HEAD', f.base);
  const result = await f.migrate();
  expect(result.notices).toContain('KB_RECOVERY: done (1 undone, 0 finished) — kept: none');
  expect(result.line).toContain('skipped (detached HEAD)');
  expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
  expect(existsSync(f.path(JOURNAL))).toBe(false);
}, cutTestTimeout(1)); // 511 ms alone.

it('keeps a journal when recovery cannot prove the Git layers', async () => {
  const f = fixture();
  await killAt(f, 'after-write:1');
  const bytes = f.read(JOURNAL);
  const exec: Exec = (file, args, options) => args.includes('ls-tree') ? Buffer.from('truncated') : execFileSync(file, args, options);
  const result = await f.migrate({ exec });
  expect(result.notices).toContain('KB_RECOVERY: failed (git proof; site=before-tree)');
  expect(result.line).toContain('KB_MIGRATION: failed (recovery)');
  expect(f.layers(KB)).toEqual([OKF, LEGACY, LEGACY]);
  expect(f.read(JOURNAL)).toBe(bytes);
  expect(existsSync(f.path(LOCK))).toBe(false);
}, cutTestTimeout(1)); // 365 ms alone.

it('handles a real interrupt and restores its writes', async () => {
  const f = fixture();
  const exit = await atCut(f, 'after-write:1', (child) => { child.kill('SIGTERM'); child.send('release'); });
  expect(exit.result).toMatchObject({ code: 1, line: expect.stringContaining('failed (interrupted)') });
  expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
  expect(existsSync(f.path(JOURNAL))).toBe(false);
  expect(existsSync(f.path(LOCK))).toBe(false);
}, cutTestTimeout(1)); // 373 ms alone.

it.each(['before-lock-publish', 'after-lock-claim', 'after-lock-holder-removal'])('recovers a kill at the lock cut %s', async (point) => {
  const f = fixture();
  if (point === 'after-lock-claim') await killAt(f, 'after-lock');
  await killAt(f, point);
  expect((await f.migrate()).code).toBe(0);
  expect(f.git('rev-list', '--count', `${f.base}..HEAD`).trim()).toBe('1');
  expect(readdirSync(f.path('.git')).filter((name) => name.startsWith('devflow-knowledge.'))).toEqual([]);
}, cutTestTimeout(2)); // Publish, claim and removal arms: 516, 585 and 614 ms alone.

it('keeps the dead lock if a foreign entry appears after the exclusive claim', async () => {
  const f = fixture();
  await killAt(f, 'after-lock');
  const holder = f.read(`${LOCK}/holder`);
  const result = await f.migrate({ cut: (point) => {
    if (point === 'after-lock-claim') f.write(`${LOCK}/extra`, 'keep');
  } });
  expect(result.line).toContain('skipped (lock held)');
  expect(f.read(`${LOCK}/holder`)).toBe(holder);
  expect(f.read(`${LOCK}/extra`)).toBe('keep');
  expect(f.layers(KB)).toEqual([LEGACY, LEGACY, LEGACY]);
}, cutTestTimeout(1)); // 229 ms alone.

it.each(['live', 'dead'] as const)('allows one writer under a %s lock', async (state) => {
  const f = fixture();
  if (state === 'dead') await killAt(f, 'after-lock');
  const winner = await atCut(f, 'before-commit', async (child) => {
    expect((await f.check()).line).toContain('refused (lock held)');
    expect((await f.migrate()).line).toContain('skipped (lock held)');
    child.send('release');
  });
  expect(winner.code).toBe(0);
  expect(f.git('rev-list', '--count', `${f.base}..HEAD`).trim()).toBe('1');
}, cutTestTimeout(2)); // Live and dead arms: 598 and 664 ms alone.
