import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requireBuiltCli, sandboxEnv } from '../helpers.js';

const TIMEOUT = 60_000;
const QUESTION = 'Keep a private copy of your Claude Code sessions on this computer and learn from it? This covers every git project you open, from now on. Known secrets are removed; others can stay. The copies stay until you delete them. If you turned this on before, it can also learn from the copies that are already saved. Parts of them go to Claude to write the lessons.';
const FIRST_SESSION = 'In each project, the first session sets it up and the next one is stored.';
const PROJECT_READY = 'This project is set up now, and its next session is stored.';
const PRELOAD = fileURLToPath(new URL('./archive-cli-preload.mjs', import.meta.url));

describe('init session archive consent', { timeout: TIMEOUT }, () => {
  let home: string;
  let manifest: string;
  let consent: string;

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'archive-prompts-')));
    const pkg = join(home, 'archive-package');
    manifest = join(pkg, 'package.json');
    consent = join(home, '.devflow', 'archive', 'consent.json');
    mkdirSync(join(home, '.claude'));
    mkdirSync(join(pkg, 'dist'), { recursive: true });
    writeFileSync(manifest, JSON.stringify({ name: '@dean0x/archive', version: '0.2.0', type: 'module', bin: { archive: './dist/bin.js' } }));
    writeFileSync(join(pkg, 'dist', 'bin.js'), 'throw new Error("This test has no Git project");');
  });

  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function init({ mode = '', runtime = '', flags = [], answer = '' }: {
    mode?: string; runtime?: string; flags?: string[]; answer?: 'yes' | 'no' | '';
  } = {}) {
    const result = spawnSync(process.execPath, [
      '--import', PRELOAD, requireBuiltCli(), 'init', '--no-ambient', '--no-memory',
      '--no-curation', '--no-knowledge', '--no-hud', '--no-proxy', '--no-rules', '--security', 'user', ...flags,
    ], {
      cwd: home,
      env: sandboxEnv(home, {
        PATH: '/usr/bin:/bin', TEST_ARCHIVE_SETUP_MODE: mode, TEST_ARCHIVE_RUNTIME: runtime,
        TEST_ARCHIVE_MANIFEST: runtime === 'missing' ? '' : manifest, TEST_ARCHIVE_ANSWER: answer,
      }),
      encoding: 'utf8', timeout: TIMEOUT, killSignal: 'SIGKILL',
    });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    expect(result.status, result.error?.message ?? output).toBe(0);
    expect(existsSync(join(home, '.devflow', 'manifest.json'))).toBe(true);
    return output;
  }

  it.each(['recommended', 'advanced'])('defaults to no on a first %s install', mode => {
    const out = init({ mode });
    expect(out).toContain('Current setting: off');
    expect(out).toContain(QUESTION);
    expect(out).toContain('keep the archive off for new projects');
    expect(out).not.toContain(FIRST_SESSION);
    expect(existsSync(consent)).toBe(false);
  });

  it.each(['recommended', 'advanced'])('keeps stored consent on Enter in %s', mode => {
    init({ flags: ['--archive'] });
    // Prior archive consent can exist without an install manifest.
    if (mode === 'recommended') rmSync(join(home, '.devflow', 'manifest.json'));
    const before = readFileSync(consent, 'utf8');
    const out = init({ mode });
    expect(out).toContain(QUESTION);
    expect(out).toContain('Current setting: on');
    expect(out).toContain(FIRST_SESSION);
    expect(readFileSync(consent, 'utf8')).toBe(before);
  });

  it('turns off consent when a re-init answer changes from yes to no', () => {
    const yes = init({ mode: 'recommended', answer: 'yes' });
    expect(yes).toContain(FIRST_SESSION);
    expect(JSON.parse(readFileSync(consent, 'utf8'))).toMatchObject({ all: true });
    const no = init({ mode: 'advanced', answer: 'no' });
    expect(no).toContain('Current setting: on');
    expect(no).toContain('turn off the archive for every project and keep the stores');
    expect(no).not.toContain(FIRST_SESSION);
    expect(JSON.parse(readFileSync(consent, 'utf8'))).toMatchObject({ all: false });
  });

  it('prints the consent disclosure for --archive and keeps consent with --recommended', () => {
    const yes = init({ flags: ['--archive'] });
    expect(yes).toContain(QUESTION);
    expect(yes).toContain('The archive is on for this machine.');
    expect(yes).toContain(FIRST_SESSION);
    expect(yes.indexOf(FIRST_SESSION)).toBeGreaterThan(yes.indexOf('The archive is on for this machine.'));
    expect(yes).not.toContain(PROJECT_READY);
    const before = readFileSync(consent, 'utf8');
    expect(init({ mode: 'recommended', flags: ['--recommended'] })).not.toContain(QUESTION);
    expect(readFileSync(consent, 'utf8')).toBe(before);
  });

  it('shows each cost before the consent question', () => {
    const out = init({ mode: 'recommended' });
    expect(out).toContain(QUESTION);
    const before = out.slice(0, out.indexOf(QUESTION));
    expect(before).toContain('one MCP server process');
    expect(before).toContain('hooks add time');
    expect(before).toContain('4,400 characters');
    expect(before).toContain("Claude Code's own memory does not change.");
  });

  it.each([
    ['windows', 'The archive needs macOS or Linux.'],
    ['old-node', 'The archive needs Node 22.22 or later.'],
    ['missing', 'The archive package is not available.'],
  ])('skips the prompt and the flag on %s', (runtime, reason) => {
    for (const invocation of [{ mode: 'recommended' }, { flags: ['--archive'] }]) {
      const out = init({ runtime, ...invocation });
      expect(out.split(reason)).toHaveLength(2);
      expect(out).not.toContain(QUESTION);
      expect(existsSync(consent)).toBe(false);
    }
  });

  it('changes no consent without a terminal or archive flag', () => {
    expect(init()).not.toContain(QUESTION);
    expect(existsSync(consent)).toBe(false);
    init({ flags: ['--archive'] });
    const before = readFileSync(consent, 'utf8');
    expect(init({ runtime: 'missing', flags: ['--reset'] })).not.toContain(QUESTION);
    expect(readFileSync(consent, 'utf8')).toBe(before);
  });

  it('shows the old setting but defaults to no at an interactive reset', () => {
    init({ flags: ['--archive'] });
    const out = init({ mode: 'recommended', flags: ['--reset'] });
    expect(out).toContain(QUESTION);
    expect(out).toContain('Current setting: on');
    expect(out).not.toContain(FIRST_SESSION);
    expect(JSON.parse(readFileSync(consent, 'utf8'))).toMatchObject({ all: false });
  });
});
