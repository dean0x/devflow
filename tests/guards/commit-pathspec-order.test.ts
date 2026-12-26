/**
 * Commit pathspec-order guard.
 *
 * `git commit --only -- <paths> -m "<msg>"` does not commit: everything after `--`
 * is a pathspec, so git reads `-m` and the message as two more paths and fails with
 * `error: pathspec '-m' did not match any file(s) known to git`. The working form
 * puts every option before the separator: `git commit --only -m "<msg>" -- <paths>`.
 *
 * The Knowledge agent and the Git agent's setup-task both hand the model a scoped
 * `commit --only` recipe, and both are non-blocking — a failed commit is reported as
 * `KB_COMMIT: failed` / `CONVENTIONS_COMMIT: failed` and the run carries on, so a
 * misordered recipe never surfaces as a broken pipeline. This guard is what notices.
 *
 * It scans `src/assets/` rather than `dist/`: dist is compiled from src, so the src
 * scan sees the same text one step earlier and cannot be satisfied by a stale build.
 */

import { describe, it, expect } from 'vitest';
import { execFileSync, type ExecFileSyncOptionsWithBufferEncoding } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { ROOT, resolveAgentSource, walkFiles } from '../helpers.js';
import { GIT_NO_BACKGROUND_ENV } from '../setup/home-isolation.js';

/**
 * A `git … commit` command in which a message option follows the `--` separator.
 * The separator is matched only as a standalone word (`\s--\s`), so `--only`,
 * `--message` and `--` inside a longer flag are not mistaken for it. The span stops
 * at a backtick or newline: one inline-code command, never two joined by prose.
 */
const MESSAGE_AFTER_SEPARATOR_RE = /\bcommit\b[^`\n]*\s--\s[^`\n]*\s(?:-m|--message)(?:[\s=]|$)/;

const SCANNED_EXTENSIONS: readonly string[] = ['.md', '.mds'];

interface Site {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

/** Named collector: every commit recipe under a root that puts `-m` after `--`. */
function collectMisorderedCommits(dir: string): { filesScanned: number; sites: Site[] } {
  const files = walkFiles(dir, file => SCANNED_EXTENSIONS.some(ext => file.endsWith(ext)));
  const sites: Site[] = [];
  for (const file of files) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    readFileSync(file, 'utf-8').split('\n').forEach((text, index) => {
      if (MESSAGE_AFTER_SEPARATOR_RE.test(text)) {
        sites.push({ file: rel, line: index + 1, text: text.trim() });
      }
    });
  }
  return { filesScanned: files.length, sites };
}

describe('commit recipes place -m before the -- pathspec separator', () => {
  it('the Knowledge agent commits its two files with the message before the pathspec', () => {
    const knowledge = resolveAgentSource('knowledge').content;
    const step = knowledge.split('\n').find(line => line.includes('**Commit only those paths**'));
    expect(step, 'knowledge.md: the "Commit only those paths" step is missing').toBeDefined();

    const command = /`(kb_git commit --only [^`]+)`/.exec(step ?? '')?.[1] ?? '';
    const message = command.indexOf(' -m ');
    const separator = command.indexOf(' -- ');
    expect(
      message !== -1 && separator !== -1 && message < separator,
      `knowledge.md: the commit must read \`commit --only -m "<msg>" -- <paths>\` — after \`--\` ` +
      `git treats -m as a path and the commit fails. Got: ${command}`,
    ).toBe(true);
    expect(command.slice(separator + 4)).toBe(
      '.devflow/features/index.md .devflow/features/{slug}/KNOWLEDGE.md',
    );
  });

  it('no commit recipe in src/assets/ puts -m after --', () => {
    const scan = collectMisorderedCommits(path.join(ROOT, 'src', 'assets'));
    expect(
      scan.filesScanned,
      'src/assets/ produced no scannable files — the guard would pass by reading nothing',
    ).toBeGreaterThan(50);
    const found = scan.sites.map(s => `${s.file}:${s.line}  ${s.text}`);
    expect(
      found,
      'commit recipe(s) with -m after the `--` separator — move every option before `--`:\n  ' +
      found.join('\n  '),
    ).toEqual([]);
  });

  it('known-bad probe: the pattern reads the broken shapes and passes the working ones', () => {
    const broken: ReadonlyArray<readonly [string, string]> = [
      ['knowledge shape', '`git -C "{worktree}" commit --only -- a.md b.md -m "docs: x"`'],
      ['conventions shape', '`git -C "{worktree}" commit --only -- .devflow/conventions.md -m "docs(devflow): x"`'],
      ['long option', 'git commit -- a.md --message="x"'],
    ];
    const missed = broken.filter(([, text]) => !MESSAGE_AFTER_SEPARATOR_RE.test(text)).map(([l]) => l);
    expect(missed, `broken shape(s) the pattern no longer reads:\n  ${missed.join('\n  ')}`).toEqual([]);

    const working: ReadonlyArray<readonly [string, string]> = [
      ['message first', '`git -C "{worktree}" commit --only -m "docs: x" -- a.md b.md`'],
      ['no separator', 'git commit --only tracker.md -m "x"'],
      ['separator on a different command', '`git add -- a.md` then `git commit -m "x"`'],
      ['stage step', '`git -C "{worktree}" add -- .devflow/conventions.md`'],
    ];
    const flagged = working.filter(([, text]) => MESSAGE_AFTER_SEPARATOR_RE.test(text)).map(([l]) => l);
    expect(flagged, `working shape(s) reported as broken:\n  ${flagged.join('\n  ')}`).toEqual([]);
  });
});

type ExecOptions = ExecFileSyncOptionsWithBufferEncoding;
const HELPER = path.join(ROOT, 'src/assets/scripts/knowledge-okf.cjs');
const { inventory, main } = createRequire(import.meta.url)(HELPER) as {
  inventory: (root: string) => unknown;
  main: (argv: string[], deps: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    exec: (file: string, args: string[], options: ExecOptions) => Buffer;
  }) => Promise<{ code: number; line: string; notices: string[] }>;
};
const KB = '.devflow/features/area/KNOWLEDGE.md';
const INDEX = '.devflow/features/index.md';
const PREFIX = ['-c', 'core.fsmonitor=false', '--literal-pathspecs'];
const MESSAGE = 'docs(knowledge): store feature knowledge in the Open Knowledge Format';

function collectCommitDefects(args: readonly string[], shell: ExecOptions['shell']): string[] {
  const sep = args.indexOf('--');
  return [
    ...(shell === undefined || shell === false ? [] : ['uses a shell']),
    ...(args.slice(0, 3).join(' ') === PREFIX.join(' ') ? [] : ['unsafe Git options']),
    ...(args.slice(3, sep).join('\n') === ['commit', '--only', '-m', MESSAGE].join('\n') ? [] : ['wrong commit options or order']),
    ...(sep >= 0 && args.slice(sep + 1).sort().join('\n') === [KB, INDEX].join('\n') ? [] : ['wrong pathspecs']),
  ];
}

it('migrates with a literal two-path argv and counts hostile folders without using their names (TP-38, TP-39, TP-55)', async () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'okf-commit-argv-')));
  try {
    const cwd = path.join(base, 'work');
    const home = path.join(base, 'home');
    mkdirSync(cwd);
    mkdirSync(home);
    const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...GIT_NO_BACKGROUND_ENV };
    const git = (...args: string[]) => execFileSync('git', args, { cwd, env, timeout: 4_000 }).toString();
    const hostile = ['$(printf literal)', `has'quote"`, 'glob[?]*', 'two words', 'Upper', 'a'.repeat(51)];
    const fieldBytes = 'resource: ../../note.md\nsources: [../../note.md]\nsuperseded_by: ../../note.md\nlicense: ../../note.md\nother: ../../note.md\n';
    for (const name of ['area', ...hostile]) mkdirSync(path.join(cwd, '.devflow', 'features', name), { recursive: true });
    const write = (file: string, content: string) => writeFileSync(path.join(cwd, file), content);
    write(KB, `---\nname: Area\n${fieldBytes}---\n`);
    write(INDEX, '- **area** — src — Use for tests.\n');
    write('.devflow/note.md', 'Keep these bytes.\n');
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    const ungated = hostile.map(name => `.devflow/features/${name}/KNOWLEDGE.md`);
    for (const name of ungated) write(name, 'Keep this file as it is.\n');
    git('--literal-pathspecs', 'add', '--', KB, INDEX, '.devflow/note.md', ...ungated);
    git('commit', '-qm', 'base');
    expect(hostile.length).toBeGreaterThan(0);
    expect(inventory(cwd)).toMatchObject({ ok: true, skipped: { slug: hostile.length } });

    const calls: Array<{ file: string; args: string[]; shell: ExecOptions['shell'] }> = [];
    const result = await main([process.execPath, HELPER, 'migrate'], { cwd, env, exec(file, args, options) {
      calls.push({ file, args, shell: options.shell });
      return execFileSync(file, args, { ...options, shell: false });
    } });
    expect(result).toMatchObject({ code: 0, line: expect.stringMatching(/^KB_MIGRATION: done \(2 files, commit /) });
    const commits = calls.filter(call => call.file === 'git' && call.args.includes('commit'));
    expect(commits).toHaveLength(1);
    expect(collectCommitDefects(commits[0].args, commits[0].shell)).toEqual([]);
    expect(calls.some(call => call.shell !== undefined && call.shell !== false)).toBe(false);
    const observed = [...calls.flatMap(call => call.args), result.line, ...result.notices].join('\n');
    for (const name of [...hostile, 'note.md']) expect(observed).not.toContain(name);
    expect(git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim().split('\n')).toEqual([KB, INDEX]);
    expect(git('show', `HEAD:${KB}`)).toBe(`---\ntype: Feature Knowledge\ntitle: Area\n${fieldBytes}---\n`);
    expect(readFileSync(path.join(cwd, '.devflow/note.md'), 'utf8')).toBe('Keep these bytes.\n');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

it('reports a bad migration pathspec, option order, shell or fsmonitor setting (TP-38)', () => {
  const good = [...PREFIX, 'commit', '--only', '-m', MESSAGE, '--', INDEX, KB];
  expect(collectCommitDefects(good, false)).toEqual([]);
  expect(collectCommitDefects(good, true)).toEqual(['uses a shell']);
  expect(collectCommitDefects(good.map(arg => arg === 'core.fsmonitor=false' ? 'core.fsmonitor=true' : arg), undefined))
    .toEqual(['unsafe Git options']);
  expect(collectCommitDefects(good.map(arg => arg === '--literal-pathspecs' ? '--glob-pathspecs' : arg), false))
    .toEqual(['unsafe Git options']);
  expect(collectCommitDefects([...PREFIX, 'commit', '--only', '--', INDEX, KB, '-m', MESSAGE], false))
    .toEqual(['wrong commit options or order', 'wrong pathspecs']);
  expect(collectCommitDefects([...good.slice(0, -2), '.devflow/features'], false)).toEqual(['wrong pathspecs']);
  for (const flag of ['--all', '--force', '--no-verify', '--amend']) {
    expect(collectCommitDefects([...good.slice(0, 4), flag, ...good.slice(4)], false)).toEqual(['wrong commit options or order']);
  }
  expect(collectCommitDefects(good.map(arg => arg === 'commit' ? 'push' : arg), false)).toEqual(['wrong commit options or order']);
  const source = readFileSync(HELPER, 'utf8');
  const scope = /^(?:async )?function scopedCommit\([^\n]*\n([\s\S]*?)^}/m.exec(source)?.[1] ?? '';
  // The migration test observes the injected exec path. The production child must use the same argv and options.
  expect(scope).toContain("spawn('git', args, options)");
  expect(scope).not.toMatch(/\bshell\b|(?<!\.)\bexec\(/);
});
