import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from '../helpers.js';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import * as archiveCopy from '../../src/cli/commands/archive-copy.js';
import { ARCHIVE_LESSONS_VERSION, archiveInitSetting, resolveArchiveInitAction, resolveArchiveRecommendation } from '../../src/cli/commands/init-seed.js';
import { loadArchiveRuntime } from '../../src/core/archive-bundle.js';
import { resolveAsk, shouldAsk } from '../../src/cli/commands/prompt-io.js';
import type { ArchiveConsentSnapshotRead } from '../../src/core/archive-consent.js';

const { archiveDisclosure } = archiveCopy;

it('matches the shown terms to the packaged Archive and keeps Recommended opt-in', () => {
  const manifest: { optionalDependencies: Record<string, string> } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const pin = manifest.optionalDependencies['@dean0x/archive'] ?? '';
  const runtime = loadArchiveRuntime();
  if (!runtime.ok) throw new Error('Cannot load the archive runtime');
  expect(ARCHIVE_LESSONS_VERSION, 'A default of on needs a separate decision.').toBe('');
  expect(archiveCopy.ARCHIVE_DISCLOSURE_TERMS).toBe(runtime.value.archiveTermsNumber(pin));
});

const TIMEOUT = 60_000;
const QUESTION = 'Turn on Unified long-term memory?';
const NAME = 'Unified long-term memory';
const TAGLINE = 'One memory for all your Claude Code sessions.';
const FIRST_SESSION = 'In each project, setup occurs at the first session.';
const PROJECT_READY = 'This project is set up now, and its next session is stored.';
const PRELOAD = fileURLToPath(new URL('./archive-cli-preload.mjs', import.meta.url));

describe.each(['', '4.1.0'])('archive value table with lessons version %j', lessonsVersion => {
  const missing = { ok: true, value: { kind: 'missing' } } as const;
  const saved: ArchiveConsentSnapshotRead = { ok: true, value: { kind: 'valid', revision: '1:2:3', consent: { v: 1, all: true, bundle: '0.2.5', projects: {} } } };
  const recommended = lessonsVersion === '' ? 'keep' : 'recommended-yes';
  type Options = Partial<Parameters<typeof resolveArchiveRecommendation>[0]> & { recommendedAnswer?: boolean };
  const rows: [string, Options, string][] = [
    ['new terminal Yes', { recommendedAnswer: true }, recommended],
    ['new terminal No', { recommendedAnswer: false }, 'ask'],
    ['new customize', { customize: true }, 'ask'],
    ['new terminal flag', { recommended: true }, recommended],
    ['new headless flag', { isTTY: false, recommended: true }, 'keep'],
    ['new headless', { isTTY: false }, 'keep'],
    ['saved terminal', { source: 'saved', consent: saved }, 'keep'],
    ['saved Recommended', { source: 'saved', consent: saved, recommended: true }, 'keep'],
    ['saved plugin', { source: 'saved', consent: saved, plugin: true }, 'keep'],
    ['saved headless', { source: 'saved', consent: saved, isTTY: false }, 'keep'],
    ['saved customize', { source: 'saved', consent: saved, customize: true }, 'ask'],
    ['uninstall copy without consent', { source: 'uninstall-copy' }, lessonsVersion ? 'ask' : 'keep'],
    ['uninstall copy with a flag', { source: 'uninstall-copy', recommended: true }, 'keep'],
    ['rejected terminal', { source: 'rejected' }, 'ask'],
    ['rejected Recommended', { source: 'rejected', recommended: true }, 'keep'],
    ['rejected headless', { source: 'rejected', isTTY: false }, 'keep'],
    ['reset terminal choice', { reset: true, recommendedAnswer: true, consent: saved }, lessonsVersion ? 'recommended-yes' : 'off'],
    ['reset customize', { reset: true, customize: true, consent: saved }, 'ask'],
    ['reset flag', { reset: true, recommended: true, consent: saved }, 'off'],
    ['headless reset flag', { reset: true, recommended: true, isTTY: false, consent: saved }, 'off'],
    ['headless reset alone', { reset: true, isTTY: false, consent: saved }, 'keep'],
    ['invalid consent', { recommended: true, consent: { ok: false, error: 'INVALID_CONSENT' } }, 'keep'],
    ['unsupported runtime', { recommendedAnswer: true, available: false }, 'unavailable'],
    ['explicit off', { override: false, available: false }, 'off'],
    ['explicit on', { override: true, recommended: true }, 'explicit-yes'],
  ];

  it.each(rows)('%s', (_name, options, expected) => {
    const input = { source: 'new' as const, isTTY: true, plugin: false, customize: false, consent: missing, available: true, ...options };
    const setting = archiveInitSetting(lessonsVersion);
    expect(setting.since).toBe(lessonsVersion || '3.33.0');
    const hasConsent = input.consent?.ok === true && input.consent.value.kind === 'valid' && input.consent.value.consent.all;
    const scope = resolveAsk(input);
    const ask = shouldAsk({ ask: scope, isNew: setting.recommended && !hasConsent, hasCliOverride: input.override !== undefined, canRunHere: input.available });
    const recommendation = resolveArchiveRecommendation(input, lessonsVersion);
    expect(resolveArchiveInitAction({ ...input, ask, recommendation, hasConsent })).toBe(expected);
  });
});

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
    const output = run(['init', '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge',
      '--no-hud', '--no-proxy', '--no-rules', '--security', 'user', ...flags], mode, runtime, answer);
    expect(existsSync(join(home, '.devflow', 'manifest.json'))).toBe(true);
    return output;
  }

  function run(args: string[], mode = '', runtime = '', answer = '') {
    const result = spawnSync(process.execPath, managedCliArgs(['--import', PRELOAD, requireBuiltCli(), ...args]), {
      cwd: home,
      env: sandboxEnv(home, {
        PATH: '/usr/bin:/bin', TEST_ARCHIVE_SETUP_MODE: mode, TEST_ARCHIVE_RUNTIME: runtime,
        TEST_ARCHIVE_MANIFEST: runtime === 'missing' ? '' : manifest, TEST_ARCHIVE_ANSWER: answer,
      }),
      encoding: 'utf8', timeout: TIMEOUT, killSignal: 'SIGKILL',
    });
    const output = stripVTControlCharacters((result.stdout ?? '') + (result.stderr ?? ''));
    expect(result.status, result.error?.message ?? output).toBe(0);
    return output;
  }

  it('defaults to no on a first customized install', () => {
    const out = init({ mode: 'advanced', flags: ['--customize'] });
    expect(out).toContain('Current setting: not set');
    expect(out).toContain(QUESTION);
    expect(out).toContain('Yes\nNo');
    expect(out).not.toContain(FIRST_SESSION);
    expect(existsSync(consent)).toBe(false);
  });

  it('leaves the archive off without a question on a first recommended install', () => {
    const out = init({ mode: 'recommended' });
    expect(out).not.toContain(QUESTION);
    expect(out).not.toContain(TAGLINE);
    expect(out).toContain(`${NAME}: off.`);
    expect(out).toContain('To turn it on: npx devflow-kit archive --enable');
    expect(out.split('\n').filter(line => line.includes(`${NAME}: off.`) ||
      line.includes('To turn it on: npx devflow-kit archive --enable')).every(line => line.length <= 80)).toBe(true);
    expect(out).not.toContain(FIRST_SESSION);
    expect(existsSync(consent)).toBe(false);
  });

  it('leaves the archive off without a disclosure for the recommended flag in a terminal or pipe', () => {
    for (const mode of ['recommended', '']) {
      const out = init({ mode, flags: ['--recommended'] });
      expect(out).not.toContain(TAGLINE);
      expect(out).not.toContain(QUESTION);
      expect(existsSync(consent)).toBe(false);
    }
  });

  it('keeps off even if --archive comes after --no-archive', () => {
    init({ flags: ['--archive'] });
    const out = init({ flags: ['--no-archive', '--archive'] });
    expect(out).not.toContain(TAGLINE);
    expect(JSON.parse(readFileSync(consent, 'utf8'))).toMatchObject({ all: false });
  });

  it('keeps project consent byte for byte when Enter accepts machine No', () => {
    init();
    storedProject();
    const before = readFileSync(consent, 'utf8');
    const out = init({ mode: 'advanced', flags: ['--customize'] });
    expect(out).toContain(QUESTION);
    expect(out).toContain('Current setting: off');
    expect(readFileSync(consent, 'utf8')).toBe(before);
  });

  it('keeps stored consent on Enter during customization', () => {
    init({ flags: ['--archive'] });
    const before = readFileSync(consent, 'utf8');
    const out = init({ mode: 'advanced', flags: ['--customize'] });
    expect(out).toContain(QUESTION);
    expect(out).toContain('Current setting: on');
    expect(out).toContain(FIRST_SESSION);
    expect(readFileSync(consent, 'utf8')).toBe(before);
  });

  it('keeps stored consent without an install manifest on the recommended path', () => {
    init({ flags: ['--archive'] });
    rmSync(join(home, '.devflow', 'manifest.json'));
    const before = readFileSync(consent, 'utf8');
    const out = init({ mode: 'recommended' });
    expect(out).not.toContain(QUESTION);
    expect(readFileSync(consent, 'utf8')).toBe(before);
  });

  it('turns off consent when a re-init answer changes from yes to no', () => {
    const yes = init({ mode: 'advanced', flags: ['--customize'], answer: 'yes' });
    expect(yes).toContain(FIRST_SESSION);
    expect(JSON.parse(readFileSync(consent, 'utf8'))).toMatchObject({ all: true });
    const no = init({ mode: 'advanced', flags: ['--customize'], answer: 'no' });
    expect(no).toContain('Current setting: on');
    expect(no).toContain('Yes\nNo');
    expect(no).not.toContain(FIRST_SESSION);
    expect(JSON.parse(readFileSync(consent, 'utf8'))).toMatchObject({ all: false });
  });

  it('prints the consent disclosure for --archive and keeps consent with --recommended', () => {
    const yes = init({ flags: ['--archive'] });
    expect(yes).toContain(TAGLINE);
    expect(yes).not.toContain(QUESTION);
    expect(yes).toContain('Unified long-term memory is on for this machine.');
    expect(yes).toContain(FIRST_SESSION);
    expect(yes.indexOf(FIRST_SESSION)).toBeGreaterThan(yes.indexOf('Unified long-term memory is on for this machine.'));
    expect(yes).not.toContain(PROJECT_READY);
    const before = readFileSync(consent, 'utf8');
    expect(init({ mode: 'recommended', flags: ['--recommended'] })).not.toContain(QUESTION);
    expect(readFileSync(consent, 'utf8')).toBe(before);
  });

  it('shows the same disclosure in init and archive --enable', () => {
    const out = init({ mode: 'advanced', flags: ['--customize'] });
    const box = /◇ {2}Unified long-term memory ─[^╯]+╯/u.exec(out)?.[0] ?? '';
    const text = box.split('\n').slice(1, -1).map(line => line.slice(3, -1).trimEnd())
      .join('\n').trimStart().split('\n\nCurrent setting:')[0] ?? '';
    expect(text).toContain(TAGLINE);
    expect(text).toContain('It removes known secrets. Other secrets can stay.');
    expect(text).toContain('at most one call in\n30 minutes and ten in 24 hours, about 150,000 tokens a day.');
    expect(out.indexOf(box)).toBeLessThan(out.indexOf(QUESTION));
    expect(existsSync(consent)).toBe(false);
    const enabled = run(['archive', '--enable']);
    expect(enabled).toContain(`${NAME}\n${text}\n`);
    expect(JSON.parse(readFileSync(consent, 'utf8'))).toMatchObject({ all: true });
  });

  it('fits the recommended disclosure with its opt-out command in 80 columns', () => {
    const text = archiveDisclosure('recommended');
    expect(text.startsWith(TAGLINE)).toBe(true);
    expect(text).toContain('Recommended turns this on.');
    expect(text).toContain('To install without it: npx devflow-kit init --recommended --no-archive');
    expect(text.split('\n').every(line => line.length + 6 <= 80)).toBe(true);
  });

  it.each([
    ['windows', 'It needs macOS or Linux.'],
    ['old-node', 'It needs Node.js 22.22 or later.'],
    ['missing', 'Its package is not installed.'],
  ])('skips the question and reports the reason once on %s', (runtime, reason) => {
    const line = `${NAME}: off. ${reason}`;
    const first = init({ runtime, mode: 'recommended' });
    expect(first.split(line)).toHaveLength(2);
    expect(first).toContain('Installed:');
    expect(first.indexOf(line)).toBeLessThan(first.indexOf('Installed:'));
    expect(first).not.toContain(QUESTION);
    expect(init({ runtime })).not.toContain(NAME);
    const explicit = init({ runtime, flags: ['--archive'] });
    expect(explicit.split(line)).toHaveLength(2);
    expect(existsSync(consent)).toBe(false);
  });

  it('reports a missing package on the first full init after HUD-only', () => {
    const line = `${NAME}: off. Its package is not installed.`;
    expect(run(['init', '--hud-only'], '', 'missing')).not.toContain(line);
    expect(init({ runtime: 'missing' })).toContain(line);
    expect(init({ runtime: 'missing' })).not.toContain(line);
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
    const notices = out.split('\n').filter(line => /Unified long-term memory is off.*stores stay/i.test(line));
    expect(notices.length, 'one off notice').toBe(1);
    for (const store of stores) {
      expect(out.split(store).length, 'one line per store').toBe(2);
      expect(existsSync(store)).toBe(true);
    }
  });

  it.each([
    ['machine', 'recommended', ['--recommended']],
    ['project', '', []],
  ] as const)('keeps %s consent and warns when the package is missing', (scope, mode, flags) => {
    init(scope === 'machine' ? { flags: ['--archive'] } : {});
    if (scope === 'project') storedProject();
    const before = readFileSync(consent, 'utf8');
    const out = init({ mode, flags: [...flags], runtime: 'missing' });
    expect(readFileSync(consent, 'utf8')).toBe(before);
    expect(out).not.toContain(QUESTION);
    expect(out.split(`${NAME} stays on.`)).toHaveLength(2);
    expect(out).toContain('Its package is not installed.');
    expect(out).toContain('To turn it off: npx devflow-kit init --no-archive');
  });

  it('does not report a change on a reset when the package is missing and the archive is off', () => {
    const out = init({ mode: 'recommended', runtime: 'missing', flags: ['--reset'] });
    expect(out).toContain(`${NAME}: off. Its package is not installed.`);
    expect(out).not.toMatch(/Unified long-term memory (is|was|went) off/i);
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
    const out = init({ mode: 'advanced', flags: ['--reset', '--customize'] });
    expect(out).toContain(QUESTION);
    expect(out).toContain('Current setting: on');
    expect(out).not.toContain(FIRST_SESSION);
    expect(JSON.parse(readFileSync(consent, 'utf8'))).toMatchObject({ all: false });
  });
});
