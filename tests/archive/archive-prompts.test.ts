import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requireBuiltCli, sandboxEnv } from '../helpers.js';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';

const TIMEOUT = 60_000;
const QUESTION = 'Keep a private copy of your Claude Code sessions on this computer and learn from it? This covers every git project you open, from now on. Known secrets are removed; others can stay. The copies stay until you delete them. If you turned this on before, it can also learn from the copies that are already saved. Parts of them go to Claude to write the lessons.';
const LESSONS_OFF = 'The lessons do not run on Windows yet. The archive saves your sessions.';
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
    writeFileSync(manifest, JSON.stringify({ name: '@dean0x/archive', version: '0.2.5', type: 'module', bin: { archive: './dist/bin.js' } }));
    writeFileSync(join(pkg, 'dist', 'bin.js'), `
      import { existsSync } from 'node:fs';
      if (process.argv[2] !== 'uninstall') throw new Error('Unexpected archive call');
      console.log(existsSync('.git/archive-store') ? 'uninstalled' : 'No store was found. No owned hook entries were found.');
    `);
  });

  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function init({ mode = '', runtime = '', flags = [], answer = '' }: {
    mode?: string; runtime?: string; flags?: string[]; answer?: 'yes' | 'no' | '';
  } = {}) {
    const result = spawnSync(process.execPath, [
      '--import', PRELOAD, requireBuiltCli(), 'init',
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
    expect(out).not.toContain(LESSONS_OFF);
    expect(out).toContain('The archive keeps its store in the clone. Deletion of the clone deletes it too.');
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

  it.each([
    { form: 'prompted', mode: 'recommended', flags: [] },
    { form: 'unprompted', mode: '', flags: ['--archive'] },
  ])('shows the lessons notice after the question in $form init on Windows', ({ mode, flags }) => {
    writeFileSync(manifest, JSON.stringify({ name: '@dean0x/archive', version: '0.6.0-beta.1', type: 'module', bin: { archive: './dist/bin.js' } }));
    const out = init({ mode, flags, runtime: 'windows' });
    const lines = out.split('\n');
    const question = lines.findIndex(line => line.includes(QUESTION));
    expect(question).toBeGreaterThanOrEqual(0);
    expect(lines[question + 1]).toContain(LESSONS_OFF);
    expect(out.split(LESSONS_OFF)).toHaveLength(2);
    expect(out).toContain('The archive keeps its store in your user folder. The store stays when you delete the clone.');
    expect(out).not.toContain('Deletion of the clone deletes it too.');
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

  function storedProject(): readonly string[] {
    const repo = join(home, 'project');
    mkdirSync(repo);
    const git = spawnSync('git', ['init', '-q'], {
      cwd: repo, env: sandboxEnv(home), encoding: 'utf8', timeout: TIMEOUT, killSignal: 'SIGKILL',
    });
    expect(git.status, git.stderr).toBe(0);
    const api = loadArchiveConsent();
    if (!api.ok) throw new Error('Cannot load the consent writer.');
    expect(api.value.projectYes(join(home, '.devflow'), join(repo, '.git'), '0.2.5').ok).toBe(true);
    const active = join(repo, '.git', 'archive-store');
    const legacy = join(repo, '.archive');
    mkdirSync(active);
    mkdirSync(legacy);
    writeFileSync(join(legacy, 'project.json'), JSON.stringify({ schema: 1, project_id: 'test-project' }));
    return [active, legacy];
  }

  it('turns the archive off and names each store once on a reset without the package', () => {
    init({ flags: ['--archive'] });
    const stores = storedProject();
    const out = init({ mode: 'recommended', runtime: 'missing', flags: ['--reset'] });
    expect(out).not.toContain(QUESTION);
    expect(JSON.parse(readFileSync(consent, 'utf8'))).toMatchObject({
      all: false, projects: { [join(home, 'project', '.git')]: { state: 'off' } },
    });
    const notices = out.split('\n').filter(line => /archive is off.*stores stay/i.test(line));
    expect(notices.length, 'one off notice').toBe(1);
    for (const store of stores) {
      expect(out.split(store).length, 'one line per store').toBe(2);
      expect(existsSync(store)).toBe(true);
    }
  });

  it.each(['machine', 'project'])('keeps %s consent and names the off command when the package is missing', scope => {
    init(scope === 'machine' ? { flags: ['--archive'] } : {});
    if (scope === 'project') storedProject();
    const before = readFileSync(consent, 'utf8');
    const out = init({ mode: 'advanced', runtime: 'missing' });
    expect(readFileSync(consent, 'utf8')).toBe(before);
    expect(out).not.toContain(QUESTION);
    expect(/archive stays on[^\n]*devflow init --no-archive/i.test(out), 'one warning with the off command').toBe(true);
  });

  it('does not report a change on a reset when the package is missing and the archive is off', () => {
    const out = init({ mode: 'recommended', runtime: 'missing', flags: ['--reset'] });
    expect(out).toMatch(/archive package is not available/i);
    expect(out).not.toMatch(/archive (is|was|turned) off/i);
    expect(existsSync(consent)).toBe(false);
  });

  it('turns the archive off without a question for a recommended reset in a terminal', () => {
    init({ flags: ['--archive'] });
    expect(init({ mode: 'recommended', flags: ['--recommended', '--reset'] })).not.toContain(QUESTION);
    expect(JSON.parse(readFileSync(consent, 'utf8'))).toMatchObject({ all: false });
  });

  it('changes no consent without a terminal or archive flag', () => {
    expect(init()).not.toContain(QUESTION);
    expect(existsSync(consent)).toBe(false);
    init({ flags: ['--archive'] });
    const before = readFileSync(consent, 'utf8');
    expect(init({ flags: ['--reset'] })).not.toContain(QUESTION);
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
