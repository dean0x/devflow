import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { resolveArchivePackage } from '../src/core/archive-bundle.js';
import { CANCEL, ENTER, NEXT, SUBPROCESS_TIMEOUT_MS, createInitSandbox, runInitTerminal, trash } from './init-pty-helpers.js';

const WORKFLOWS = 'Step 1 — Workflow plugins';
const LANGUAGES = 'Step 2 — Language & ecosystem plugins';
const SETUP = 'Setup mode';
const ARCHIVE = 'Keep a private copy of your Claude Code sessions on this computer and learn from it? This covers every git project you open, from now on. Known secrets are removed; others can stay. The copies stay until you delete them. If you turned this on before, it can also learn from the copies that are already saved. Parts of them go to Claude to write the lessons.';
const PROXY = 'Enable external model routing (GPT models via your OpenAI/Codex subscription)?';
const COMPLIANCE = 'Enable compliance?';
const TRACKER = 'Issue tracker for this machine';
const GATE = 'Gate level for this machine';
const HUD = 'Enable HUD? (Recommended)';
const KNOWLEDGE = 'Enable feature knowledge bases? (Recommended)';
const RULES = 'Enable rules? (Recommended)';
const DENY = 'How should Devflow install the deny list?';
const MANAGED = 'Continue with managed settings?';
const SAFE_DELETE = 'Install safe-delete';
const COMMON = [COMPLIANCE, TRACKER, GATE];
const ADVANCED = [
  'Enable ambient mode?', 'Enable working memory?', HUD, KNOWLEDGE, 'Enable curation?', RULES,
  'Enable the behavior rule?', PROXY, ...COMMON, 'Suppress AI attribution in commits and PRs?',
  'Create .claudeignore? (Recommended)',
];
const ARCHIVE_QUESTIONS = (await resolveArchivePackage()).ok ? [ARCHIVE] : [];
const BASELINE = {
  Recommended: [WORKFLOWS, LANGUAGES, SETUP, ...ARCHIVE_QUESTIONS, ...COMMON],
  Advanced: [WORKFLOWS, LANGUAGES, SETUP, ...ARCHIVE_QUESTIONS, ...ADVANCED, SAFE_DELETE, DENY, MANAGED],
  Second: [WORKFLOWS, LANGUAGES, ...ARCHIVE_QUESTIONS, ...ADVANCED, DENY, MANAGED],
};
type Mode = keyof typeof BASELINE;
type Sandbox = ReturnType<typeof createInitSandbox>;

function sandboxForTest(): Sandbox {
  const sandbox = createInitSandbox();
  onTestFinished(sandbox.dispose);
  return sandbox;
}

function questionKey(sandbox: Sandbox, question: string): string {
  // Clack can wrap within the absolute path; keep the rest of the text fixed.
  const safeDelete = `Install safe-delete to ${join(sandbox.home, '.bashrc')}? (uses ${trash})`;
  if (question.replaceAll(' ', '') === safeDelete.replaceAll(' ', '')) return SAFE_DELETE;
  return question;
}

function answers(sandbox: Sandbox, mode: Mode, cancelAt?: string) {
  return (text: string) => {
    const question = questionKey(sandbox, text);
    if (question === cancelAt) return CANCEL;
    if (!BASELINE[mode].includes(question)) return undefined;
    if (question === MANAGED || question === SAFE_DELETE) return NEXT + ENTER;
    if (question === SETUP && mode === 'Advanced') return NEXT + ENTER;
    return ENTER;
  };
}

function snapshotHome(home: string): Map<string, string> {
  const entries = readdirSync(home, { recursive: true, withFileTypes: true });
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.length).toBeLessThan(4000);
  return new Map(entries.map(entry => {
    const file = join(entry.parentPath, entry.name);
    const mode = lstatSync(file).mode;
    let content = '';
    if (entry.isFile()) content = readFileSync(file, 'base64');
    if (entry.isSymbolicLink()) content = readlinkSync(file);
    return [relative(home, file), `${mode}:${content}`];
  }));
}

const TIMEOUT = SUBPROCESS_TIMEOUT_MS + 2_000;
describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('init in a real terminal', () => {
  it.each(['Recommended', 'Advanced', 'Second'] as const)('records the %s questions in order', async mode => {
    const sandbox = sandboxForTest();
    if (mode === 'Second') {
      const first = await runInitTerminal(sandbox, answers(sandbox, 'Recommended'));
      expect(first.status, first.output.slice(-3000)).toBe(0);
      expect(first.questions).toEqual(BASELINE.Recommended);
    }
    const result = await runInitTerminal(sandbox, answers(sandbox, mode));
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions.map(text => questionKey(sandbox, text))).toEqual(BASELINE[mode]);
    expect(existsSync(join(sandbox.home, '.devflow', 'manifest.json'))).toBe(true);
    expect(existsSync(sandbox.claudeCalls)).toBe(false);
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it('starts from new install values after HUD-only when there is no uninstall copy', async () => {
    const sandbox = sandboxForTest();
    const hud = await runInitTerminal(sandbox, () => undefined, ['--hud-only']);
    expect(hud.status, hud.output.slice(-3000)).toBe(0);

    const result = await runInitTerminal(sandbox, () => undefined, ['--recommended']);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual([]);
    const manifest = JSON.parse(readFileSync(join(sandbox.home, '.devflow', 'manifest.json'), 'utf8'));
    expect(manifest.features).toMatchObject({ hud: true, rules: true });
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it.each([false, true])('keeps archive and safe-delete off over a rejected manifest (HUD-only first: %s)', async hudFirst => {
    const sandbox = sandboxForTest();
    const devflow = join(sandbox.home, '.devflow');
    mkdirSync(devflow);
    const manifestPath = join(devflow, 'manifest.json');
    writeFileSync(manifestPath, '{"features":{"gateLevel":"lean"}}');
    if (hudFirst) {
      const hud = await runInitTerminal(sandbox, () => undefined, ['--hud-only']);
      expect(hud.status, hud.output.slice(-3000)).toBe(0);
      expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toMatchObject({ plugins: [], knownPlugins: [] });
    }

    const result = await runInitTerminal(sandbox, () => undefined, ['--recommended']);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual([]);
    expect(existsSync(join(sandbox.home, '.bashrc'))).toBe(false);
    expect(existsSync(join(devflow, 'archive', 'consent.json'))).toBe(false);
    expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toMatchObject({ features: { gateLevel: 'lean' } });
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it.each([true, false])('uses the flag value on disk after a question (new hand value: %s)', async addHandValue => {
    const sandbox = sandboxForTest();
    const path = join(sandbox.home, '.claude', 'settings.json');
    if (!addHandValue) writeFileSync(path, '{"showTurnDuration":false}');
    const answer = answers(sandbox, 'Recommended');
    const result = await runInitTerminal(sandbox, question => {
      if (question === SETUP) writeFileSync(path, addHandValue ? '{"showTurnDuration":false}' : '{}');
      return answer(question);
    });
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(JSON.parse(readFileSync(path, 'utf8')).showTurnDuration).toBe(!addHandValue);
    const saved = JSON.parse(readFileSync(join(sandbox.home, '.devflow', 'manifest.json'), 'utf8'));
    expect(saved.features.flags['show-turn-duration']).toBe(!addHandValue);
  }, TIMEOUT);

  it('warns about a rejected manifest before it asks a question', async () => {
    const sandbox = sandboxForTest();
    const devflow = join(sandbox.home, '.devflow');
    mkdirSync(devflow);
    writeFileSync(join(devflow, 'manifest.json'), '{"features":{"gateLevel":"lean"}}');

    const result = await runInitTerminal(sandbox, answers(sandbox, 'Advanced', WORKFLOWS));
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual([WORKFLOWS]);
    const warning = result.output.indexOf('Could not read the saved settings');
    expect(warning).toBeGreaterThanOrEqual(0);
    expect(warning).toBeLessThan(result.output.indexOf(WORKFLOWS));
  }, TIMEOUT);

  it.each([COMPLIANCE, TRACKER, GATE, ...ARCHIVE_QUESTIONS, PROXY, WORKFLOWS, LANGUAGES, HUD, KNOWLEDGE, RULES])(
    'cancels at "%s" without a change to HOME', async question => {
      const sandbox = sandboxForTest();
      const before = snapshotHome(sandbox.home);
      const result = await runInitTerminal(sandbox, answers(sandbox, 'Advanced', question));
      expect(result.status, result.output.slice(-3000)).toBe(0);
      expect(result.questions.at(-1)).toBe(question);
      expect(result.output).toContain('Installation cancelled.');
      const after = snapshotHome(sandbox.home);
      expect([...new Set([...before.keys(), ...after.keys()])].filter(file => before.get(file) !== after.get(file))).toEqual([]);
      expect(existsSync(sandbox.claudeCalls)).toBe(false);
    }, TIMEOUT,
  );

  it('treats Cancel at safe-delete as No and still installs', async () => {
    const sandbox = sandboxForTest();
    const result = await runInitTerminal(sandbox, answers(sandbox, 'Advanced', SAFE_DELETE));
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.output).not.toContain('Installation cancelled.');
    expect(result.questions.map(text => questionKey(sandbox, text))).toEqual(BASELINE.Advanced);
    expect(existsSync(join(sandbox.home, '.bashrc'))).toBe(false);
    expect(existsSync(join(sandbox.home, '.devflow', 'manifest.json'))).toBe(true);
    expect(existsSync(join(sandbox.home, '.claude', 'settings.json'))).toBe(true);
    expect(existsSync(sandbox.claudeCalls)).toBe(false);
  }, TIMEOUT);
});
