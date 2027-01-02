/**
 * Tests for FIX 1 (issue #313): mergeDevflowSettingsTemplate in post-install.ts.
 *
 * D-SETTINGS-1: installSettings must MERGE devflow hook entries into an existing
 * settings.json rather than replacing it. A user's env block, permissions, apiKeyHelper,
 * or model assignment must never be destroyed. Parse failure must leave the file
 * byte-identical. Idempotent by exact command string.
 *
 * Coverage:
 *  - Hooks already present → changed:false (no duplicate insertion)
 *  - Hooks absent → changed:true (added)
 *  - Preserves user-owned keys untouched (env, permissions, model, etc.)
 *  - statusLine set only when absent
 *  - statusLine preserved when already set by the user
 *  - attribution is NOT injected (managed by flags pipeline — D27)
 *  - Idempotent — double merge is the same as single merge
 *  - Template hook with no command string is skipped silently
 *  - Empty template → changed:false
 */

import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { log } from '@clack/prompts';
import { configureWindowsTmpdir, mergeDevflowSettingsTemplate, installSettings, removeWindowsTmpdir } from '../src/targets/claude-code/post-install.js';
import type { HookMatcher } from '../src/targets/claude-code/hooks.js';
import { FLAG_REGISTRY } from '../src/core/flags.js';
import type { SettingFlagTarget } from '../src/core/flags.js';
import * as os from 'node:os';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolved repo root — installSettings needs it to locate the settings template.
const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeHookMatcher(command: string, timeout = 10): HookMatcher {
  return { hooks: [{ type: 'command', command, timeout }] };
}

function makeTemplate(commands: string[], statusLine = 'devflow: {branch}'): Record<string, unknown> {
  const matchers = commands.map((cmd) => makeHookMatcher(cmd));
  return {
    hooks: {
      'SessionStart': matchers,
    },
    statusLine,
  };
}

describe('temporary folder in settings', () => {
  const shortTemp = 'C:\\Users\\RUNNER~1\\Temp';
  const longTemp = 'C:\\Users\\Runner Name\\Temp';
  const expected = '/c/Users/Runner Name/Temp';
  const windows = { platform: 'win32' as const, env: {}, temp: () => shortTemp,
    realpath: (file: string) => path.win32.normalize(file).toLowerCase() === shortTemp.toLowerCase() ? longTemp : file };

  it.each(['darwin', 'linux'] as const)('does not set TMPDIR on %s', (platform) => {
    const settings = { env: { KEEP: '1' } };
    expect(configureWindowsTmpdir(settings, undefined, { ...windows, platform })).toEqual({ settings });
  });

  it('sets the long path in Git Bash form and leaves the settings alone on a repeat install', () => {
    const first = configureWindowsTmpdir({ env: { KEEP: '1' } }, undefined, windows);
    expect(first).toEqual({ settings: { env: { KEEP: '1', TMPDIR: expected } }, installed: expected });
    const second = configureWindowsTmpdir(first.settings, first.installed, windows);
    expect(second.settings).toBe(first.settings);
    expect(second.installed).toBe(expected);
  });

  it.each([undefined, longTemp])('records the current default value left by an earlier init (%s)', inherited => {
    const settings = { env: { TMPDIR: expected, KEEP: '1' } };
    expect(configureWindowsTmpdir(settings, undefined, { ...windows, env: { TMPDIR: inherited } }))
      .toEqual({ settings, installed: expected });
  });

  it('replaces the value from the last install when the temporary folder changes', () => {
    const old = '/d/Old Temp';
    const result = configureWindowsTmpdir({ env: { TMPDIR: old } }, old, windows);
    expect(result).toEqual({ settings: { env: { TMPDIR: expected } }, installed: expected });
  });

  it.each([
    { TMPDIR: expected, MSYSTEM: undefined },
    { TMPDIR: longTemp, MSYSTEM: undefined },
    { TMPDIR: expected, MSYSTEM: 'MINGW64' },
    { TMPDIR: longTemp, MSYSTEM: 'MINGW64' },
  ])('recognizes the saved TMPDIR in the environment: %j', (env) => {
    const settings = { env: { TMPDIR: expected, KEEP: '1' } };
    expect(configureWindowsTmpdir(settings, expected, { ...windows, env })).toEqual({ settings, installed: expected });

    const changedTemp = 'D:\\New Temp';
    expect(configureWindowsTmpdir(settings, expected, { ...windows, env, temp: () => changedTemp })).toEqual({
      settings: { env: { TMPDIR: '/d/New Temp', KEEP: '1' } }, installed: '/d/New Temp',
    });
  });

  it.each([{ TMPDIR: '/d/Mine' }, { tmpdir: '/d/Mine' }])('keeps a TMPDIR from settings: %j', (env) => {
    const settings = { env };
    expect(configureWindowsTmpdir(settings, undefined, windows)).toEqual({ settings, message: expect.stringContaining('settings.json') });
  });

  it.each([
    { TMPDIR: 'D:/Mine', TMP: shortTemp, TEMP: shortTemp, MSYSTEM: 'MINGW64' },
    { TMPDIR: '/tmp' },
    { TMPDIR: shortTemp, TMP: shortTemp, TEMP: shortTemp },
  ])('keeps a TMPDIR from the environment: %j', (env) => {
    const settings = { env: { KEEP: '1' } };
    expect(configureWindowsTmpdir(settings, undefined, { ...windows, env }))
      .toEqual({ settings, message: expect.stringContaining('environment') });
  });

  it.each([
    { TMPDIR: '/tmp', TMP: shortTemp, TEMP: shortTemp, MSYSTEM: 'MINGW64' },
    { TMPDIR: shortTemp, TMP: longTemp, TEMP: longTemp, MSYSTEM: 'MINGW64' },
  ])('uses the Windows temporary folder with Git Bash defaults: %j', (env) => {
    expect(configureWindowsTmpdir({}, undefined, { ...windows, env }))
      .toEqual({ settings: { env: { TMPDIR: expected } }, installed: expected });
  });

  it('does not set TMPDIR when the temporary folder has no drive letter', () => {
    const settings = { env: { KEEP: '1' } };
    expect(configureWindowsTmpdir(settings, undefined, { ...windows, temp: () => '\\\\share\\disk\\temp' }))
      .toEqual({ settings, message: expect.stringContaining('no drive letter') });
  });

  it('does not replace an invalid env block', () => {
    const settings = { env: 'manual' };
    expect(configureWindowsTmpdir(settings, undefined, windows))
      .toEqual({ settings, message: expect.stringContaining('not an object') });
  });

  it('removes the old install value so a new TMPDIR from the environment can take effect', () => {
    const settings = { env: { TMPDIR: expected, KEEP: '1' } };
    expect(configureWindowsTmpdir(settings, expected, { ...windows, env: { TMPDIR: '/d/Mine' } }))
      .toEqual({ settings: { env: { KEEP: '1' } }, message: expect.stringContaining('environment') });
  });

  it.each([
    { env: { TMPDIR: expected, KEEP: '1' }, saved: expected, after: { env: { KEEP: '1' } } },
    { env: { TMPDIR: expected }, saved: expected, after: {} },
    { env: { TMPDIR: '/d/Mine' }, saved: expected, after: { env: { TMPDIR: '/d/Mine' } } },
    { env: { TMPDIR: expected }, saved: undefined, after: { env: { TMPDIR: expected } } },
  ])('uninstall removes only the recorded value: %j', ({ env, saved, after }) => {
    expect(removeWindowsTmpdir({ env }, saved)).toEqual(after);
  });
});

// ─── mergeDevflowSettingsTemplate ────────────────────────────────────────────

describe('mergeDevflowSettingsTemplate — FIX 1 (issue #313)', () => {

  it('returns changed:true and adds hooks when existing has none', () => {
    const existing: Record<string, unknown> = {};
    const template = makeTemplate(['/devflow/scripts/hooks/run-hook memory-worker']);
    const { changed } = mergeDevflowSettingsTemplate(existing, template);
    expect(changed).toBe(true);
    const hooks = (existing.hooks as Record<string, HookMatcher[]>)['SessionStart'] ?? [];
    expect(hooks.length).toBe(1);
    expect(hooks[0]?.hooks[0]?.command).toBe('/devflow/scripts/hooks/run-hook memory-worker');
  });

  it('returns changed:false when all template hooks are already present', () => {
    const cmd = '/devflow/scripts/hooks/run-hook memory-worker';
    const existing: Record<string, unknown> = {
      hooks: {
        'SessionStart': [makeHookMatcher(cmd)],
      },
      statusLine: 'devflow: {branch}',
    };
    const template = makeTemplate([cmd]);
    const { changed } = mergeDevflowSettingsTemplate(existing, template);
    expect(changed).toBe(false);
  });

  it('does not duplicate a hook that already exists (exact command match)', () => {
    const cmd = '/devflow/scripts/hooks/run-hook capture-turn';
    const existing: Record<string, unknown> = {
      hooks: {
        'SessionStart': [makeHookMatcher(cmd)],
      },
    };
    const template = makeTemplate([cmd]);
    mergeDevflowSettingsTemplate(existing, template);
    mergeDevflowSettingsTemplate(existing, template); // second pass
    const hooks = (existing.hooks as Record<string, HookMatcher[]>)['SessionStart'] ?? [];
    const count = hooks.filter((m) => m.hooks.some((h) => h.command === cmd)).length;
    expect(count).toBe(1);
  });

  it('preserves user keys: env block is never touched', () => {
    const existing: Record<string, unknown> = {
      env: { ANTHROPIC_API_KEY: 'sk-test-keep-me', CUSTOM_VAR: 'value' },
    };
    const template = makeTemplate(['/devflow/scripts/hooks/run-hook preamble']);
    mergeDevflowSettingsTemplate(existing, template);
    // env block must survive unchanged
    const env = existing.env as Record<string, string>;
    expect(env.ANTHROPIC_API_KEY).toBe('sk-test-keep-me');
    expect(env.CUSTOM_VAR).toBe('value');
  });

  it('preserves user keys: permissions block is never touched', () => {
    const existing: Record<string, unknown> = {
      permissions: { deny: ['Bash(*)', 'Edit(*)'] },
    };
    const template = makeTemplate(['/devflow/scripts/hooks/run-hook preamble']);
    mergeDevflowSettingsTemplate(existing, template);
    const perms = existing.permissions as Record<string, unknown>;
    expect(perms.deny).toEqual(['Bash(*)', 'Edit(*)']);
  });

  it('preserves user keys: model field is never touched', () => {
    const existing: Record<string, unknown> = {
      model: 'claude-opus-4-5',
    };
    const template = makeTemplate(['/devflow/scripts/hooks/run-hook preamble']);
    mergeDevflowSettingsTemplate(existing, template);
    expect(existing.model).toBe('claude-opus-4-5');
  });

  it('preserves user keys: apiKeyHelper is never touched', () => {
    const existing: Record<string, unknown> = {
      apiKeyHelper: '/usr/local/bin/get-api-key',
    };
    const template = makeTemplate(['/devflow/scripts/hooks/run-hook preamble']);
    mergeDevflowSettingsTemplate(existing, template);
    expect(existing.apiKeyHelper).toBe('/usr/local/bin/get-api-key');
  });

  it('sets statusLine from template when absent on existing', () => {
    const existing: Record<string, unknown> = {};
    const template = makeTemplate([], 'devflow v2');
    mergeDevflowSettingsTemplate(existing, template);
    expect(existing.statusLine).toBe('devflow v2');
  });

  it('does NOT overwrite statusLine when user already has one', () => {
    const existing: Record<string, unknown> = { statusLine: 'my-custom-status-line' };
    const template = makeTemplate([], 'devflow v2');
    mergeDevflowSettingsTemplate(existing, template);
    expect(existing.statusLine).toBe('my-custom-status-line');
  });

  /**
   * Registry-driven single-ownership guard: no flag with target.type === 'setting'
   * may have its target.key present as a top-level key in the settings merge template.
   * One writer per settings.json key class. D27: attribution (and all
   * other flag-owned keys) are written/removed exclusively by applyFlags/stripFlags.
   * A template key managed by a flag creates a double-write on every fresh install.
   */
  it('no flag-owned settings key appears as a top-level template key (D27)', async () => {
    const templatePath = path.join(REPO_ROOT, 'src/targets/claude-code/templates/settings.json');
    const template = JSON.parse(await fsp.readFile(templatePath, 'utf-8')) as Record<string, unknown>;

    // Non-vacuity: template must be a non-empty plain object
    expect(Object.keys(template).length).toBeGreaterThan(0);

    // Collect setting-target flags from the registry
    const settingFlags = FLAG_REGISTRY.filter(
      (f): f is typeof f & { target: SettingFlagTarget } => f.target.type === 'setting',
    );

    // Non-vacuity: at least one setting-target flag must exist in the registry
    expect(settingFlags.length).toBeGreaterThan(0);

    // Assert no flag-owned key appears in the template top-level
    for (const flag of settingFlags) {
      const key = flag.target.key;
      expect(
        key in template,
        `"${key}" (flag: ${flag.id}) is flag-owned — must not appear in the settings merge template (D27)`,
      ).toBe(false);
    }
  });

  it('does NOT inject attribution even when template carries an attribution block', () => {
    // Even when attribution appears in template (legacy or edge case), the
    // merge function must not write it into a user settings object that lacks one.
    // This falsifies re-introduced injection: if mergeDevflowSettingsTemplate were
    // ever to merge the attribution key, this test would fail because the template
    // carries the block and existing starts empty.
    const existing: Record<string, unknown> = {};
    const template: Record<string, unknown> = { statusLine: 's', attribution: { commit: '', pr: '' } };
    mergeDevflowSettingsTemplate(existing, template);
    expect(existing.attribution).toBeUndefined();
  });

  it('adds only the missing hooks when some are present and some are not', () => {
    const cmd1 = '/devflow/scripts/hooks/run-hook memory-worker';
    const cmd2 = '/devflow/scripts/hooks/run-hook capture-turn';
    const existing: Record<string, unknown> = {
      hooks: { 'SessionStart': [makeHookMatcher(cmd1)] }, // cmd1 present, cmd2 absent
    };
    const template: Record<string, unknown> = {
      hooks: { 'SessionStart': [makeHookMatcher(cmd1), makeHookMatcher(cmd2)] },
    };
    const { changed } = mergeDevflowSettingsTemplate(existing, template);
    expect(changed).toBe(true);
    const hooks = (existing.hooks as Record<string, HookMatcher[]>)['SessionStart'] ?? [];
    const cmds = hooks.flatMap((m) => m.hooks.map((h) => h.command));
    expect(cmds).toContain(cmd1);
    expect(cmds).toContain(cmd2);
    // cmd1 appears exactly once — no duplicate
    expect(cmds.filter((c) => c === cmd1).length).toBe(1);
  });

  it('handles multiple hook events independently', () => {
    const cmd = '/devflow/scripts/hooks/run-hook ensure-proxy';
    const existing: Record<string, unknown> = {};
    const template: Record<string, unknown> = {
      hooks: {
        'SessionStart': [makeHookMatcher(cmd)],
        'UserPromptSubmit': [makeHookMatcher(cmd)],
      },
    };
    mergeDevflowSettingsTemplate(existing, template);
    const ss = (existing.hooks as Record<string, HookMatcher[]>)['SessionStart'] ?? [];
    const up = (existing.hooks as Record<string, HookMatcher[]>)['UserPromptSubmit'] ?? [];
    expect(ss.some((m) => m.hooks.some((h) => h.command === cmd))).toBe(true);
    expect(up.some((m) => m.hooks.some((h) => h.command === cmd))).toBe(true);
  });

  it('skips a template hook entry that has no command string', () => {
    const existing: Record<string, unknown> = {};
    const template: Record<string, unknown> = {
      hooks: {
        'SessionStart': [{ hooks: [] } as unknown as HookMatcher], // no command
      },
    };
    const { changed } = mergeDevflowSettingsTemplate(existing, template);
    // No command → nothing to add → not changed from hooks (hooks key initialized but no entry pushed)
    expect(changed).toBe(false);
  });

  it('empty template results in changed:false', () => {
    const existing: Record<string, unknown> = { model: 'claude-opus-4-5' };
    const template: Record<string, unknown> = {};
    const { changed } = mergeDevflowSettingsTemplate(existing, template);
    expect(changed).toBe(false);
    expect(existing.model).toBe('claude-opus-4-5');
  });

  it('is idempotent — double merge produces same result as single merge', () => {
    const cmd = '/devflow/scripts/hooks/run-hook memory-worker';
    const existing: Record<string, unknown> = {};
    const template = makeTemplate([cmd], 'devflow v2');

    mergeDevflowSettingsTemplate(existing, template);
    const snapshotAfterFirst = JSON.stringify(existing);

    // D-SETTINGS-1: second merge must be a no-op
    const { changed: changedOnSecond } = mergeDevflowSettingsTemplate(existing, template);
    expect(changedOnSecond).toBe(false);
    expect(JSON.stringify(existing)).toBe(snapshotAfterFirst);
  });

  // ── Shape guards: `existing` is a hand-editable file ───────────────────────
  //
  // The merge mutates a user-authored object, so every branch validates shape at
  // the sink. A settings.json that is valid JSON but structurally odd must neither
  // throw (init would swallow it and skip hook installation entirely) nor lose the
  // user's own entries.

  it('leaves a non-object hooks value untouched instead of throwing', () => {
    const existing: Record<string, unknown> = { hooks: 'not-an-object' };
    const template = makeTemplate(['/devflow/scripts/hooks/run-hook memory-worker']);
    expect(() => mergeDevflowSettingsTemplate(existing, template)).not.toThrow();
    expect(existing.hooks).toBe('not-an-object');
  });

  it('leaves an array hooks value untouched instead of writing keys onto it', () => {
    const existing: Record<string, unknown> = { hooks: [] };
    const template: Record<string, unknown> = {
      hooks: { SessionStart: [makeHookMatcher('/devflow/scripts/hooks/run-hook memory-worker')] },
    };
    const { changed } = mergeDevflowSettingsTemplate(existing, template);
    // JSON.stringify would silently drop keys attached to an array — never touch it.
    expect(Array.isArray(existing.hooks)).toBe(true);
    expect((existing.hooks as unknown[]).length).toBe(0);
    expect(changed).toBe(false);
  });

  it('leaves a non-array per-event value untouched instead of throwing', () => {
    const existing: Record<string, unknown> = { hooks: { SessionStart: 'oops' } };
    const template = makeTemplate(['/devflow/scripts/hooks/run-hook memory-worker']);
    expect(() => mergeDevflowSettingsTemplate(existing, template)).not.toThrow();
    expect((existing.hooks as Record<string, unknown>).SessionStart).toBe('oops');
  });

  it('tolerates malformed existing matcher entries when deduping', () => {
    const cmd = '/devflow/scripts/hooks/run-hook memory-worker';
    const existing: Record<string, unknown> = {
      hooks: { SessionStart: ['a-string', { noHooksKey: true }, null] },
    };
    const template = makeTemplate([cmd]);
    expect(() => mergeDevflowSettingsTemplate(existing, template)).not.toThrow();
    const arr = (existing.hooks as Record<string, unknown[]>).SessionStart;
    // Foreign entries survive; the devflow hook is appended after them.
    expect(arr.length).toBe(4);
    expect(arr[0]).toBe('a-string');
  });

  it('does not introduce an empty hooks key when the template adds no hooks', () => {
    const existing: Record<string, unknown> = { model: 'claude-opus-4-5' };
    const template: Record<string, unknown> = { statusLine: 's' };
    mergeDevflowSettingsTemplate(existing, template);
    expect('hooks' in existing).toBe(false);
  });

  it('preserves existing hook order — devflow hooks appended, not prepended', () => {
    const existingCmd = '/user/custom-hook';
    const devflowCmd = '/devflow/scripts/hooks/run-hook memory-worker';
    const existing: Record<string, unknown> = {
      hooks: { 'SessionStart': [makeHookMatcher(existingCmd)] },
    };
    const template = makeTemplate([devflowCmd]);
    mergeDevflowSettingsTemplate(existing, template);
    const hooks = (existing.hooks as Record<string, HookMatcher[]>)['SessionStart'] ?? [];
    expect(hooks[0]?.hooks[0]?.command).toBe(existingCmd); // user hook comes first
    expect(hooks[1]?.hooks[0]?.command).toBe(devflowCmd);  // devflow hook appended
  });
});

describe('installSettings', () => {
  let tmpDir: string;
  let success: MockInstance<typeof log.success>;
  let warn: MockInstance<typeof log.warn>;

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'devflow-settings-test-'));
    success = vi.spyOn(log, 'success').mockImplementation(() => undefined);
    warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  const parseWarning = 'settings.json could not be parsed — Devflow hooks not added. ' +
    'Fix the JSON manually and re-run devflow init.';
  const mergeSuccess = 'Settings updated with Devflow hooks and HUD';

  it.each([false, true])('leaves invalid JSON byte-identical (verbose: %s)', async (verbose) => {
    // Arrange — write a syntactically invalid JSON (trailing comma before closing brace)
    const invalidJson = '{ "hooks": { "SessionStart": [] } , }';
    const settingsPath = path.join(tmpDir, 'settings.json');
    await fsp.writeFile(settingsPath, invalidJson, 'utf-8');
    const bytesBefore = await fsp.readFile(settingsPath);

    // Act — parse failure must bail without touching the file
    const outcome = await installSettings(tmpDir, REPO_ROOT, '/fake/devflow', verbose);

    expect(warn.mock.calls).toEqual(verbose ? [[parseWarning]] : []);
    expect(success).not.toHaveBeenCalled();

    // Assert — file bytes are identical (no byte was changed)
    const bytesAfter = await fsp.readFile(settingsPath);
    expect(bytesAfter.equals(bytesBefore)).toBe(true);

    // Assert — writeFileAtomicExclusive writes to a `.tmp.<pid>` sibling then renames;
    // on the parse-failure path it must never be created.
    const entries = await fsp.readdir(tmpDir);
    const tmpFiles = entries.filter((e) => e.includes('.tmp.'));
    expect(tmpFiles).toHaveLength(0);
    expect(outcome).toStrictEqual({ ok: false, error: { kind: 'unparseable' } });
  });

  describe.each([false, true])('incomplete hook install (verbose: %s)', (verbose) => {
    const stop = [makeHookMatcher('/fake/devflow/scripts/hooks/run-hook capture-turn')];
    const template = {
      hooks: {
        SessionStart: [makeHookMatcher('/fake/devflow/scripts/hooks/run-hook session-start-context')],
        Stop: stop,
      },
    };
    const stringHooks = '{"hooks":"foreign","statusLine":"user"}\n';

    it.each([
      { name: 'string hooks', before: stringHooks, after: stringHooks, writes: false },
      {
        name: 'string hook event',
        before: '{"hooks":{"SessionStart":"foreign"}}\n',
        after: JSON.stringify({ hooks: { SessionStart: 'foreign', Stop: stop } }, null, 2) + '\n',
        writes: true,
      },
      { name: 'top-level array', before: '[ ]\n', after: '[]\n', writes: true },
    ])('preserves file bytes and messages for $name but returns failure', async ({ before, after, writes }) => {
      const templateDir = path.join(tmpDir, 'src', 'targets', 'claude-code', 'templates');
      await fsp.mkdir(templateDir, { recursive: true });
      await fsp.writeFile(path.join(templateDir, 'settings.json'), JSON.stringify(template));
      const settingsPath = path.join(tmpDir, 'settings.json');
      await fsp.writeFile(settingsPath, before);

      const outcome = await installSettings(tmpDir, tmpDir, '/fake/devflow', verbose);

      expect(await fsp.readFile(settingsPath)).toEqual(Buffer.from(after));
      expect(success.mock.calls).toEqual(verbose && writes ? [[mergeSuccess]] : []);
      expect(warn).not.toHaveBeenCalled();
      expect(outcome).toStrictEqual({ ok: false, error: { kind: 'missing-hooks' } });
    });
  });

  it('(b) adds hooks while preserving env and permissions blocks byte-for-byte (wiring pin)', async () => {
    // Arrange — valid settings with env + permissions but no hooks
    const existingSettings: Record<string, unknown> = {
      env: { ANTHROPIC_BASE_URL: 'https://my-gateway.example.com', MY_VAR: 'keep-me' },
      permissions: { allow: ['Read(*)'], deny: ['Bash(rm -rf *)'] },
    };
    const settingsPath = path.join(tmpDir, 'settings.json');
    await fsp.writeFile(settingsPath, JSON.stringify(existingSettings, null, 2) + '\n', 'utf-8');

    const outcome = await installSettings(tmpDir, REPO_ROOT, '/fake/devflow', true);

    expect(outcome).toEqual({ ok: true, value: 'written' });
    expect(success.mock.calls).toEqual([[mergeSuccess]]);
    expect(warn).not.toHaveBeenCalled();

    // Assert — hooks were added (template carries hooks for SessionStart, Stop, etc.)
    const result = JSON.parse(await fsp.readFile(settingsPath, 'utf-8')) as Record<string, unknown>;
    expect(result.hooks).toBeDefined();
    const hooks = result.hooks as Record<string, unknown[]>;
    const hookEventCount = Object.values(hooks).filter(
      (arr) => Array.isArray(arr) && arr.length > 0,
    ).length;
    expect(hookEventCount).toBeGreaterThan(0);

    // Assert — env block survived byte-for-byte
    expect(result.env).toEqual(existingSettings.env);

    // Assert — permissions block survived byte-for-byte
    expect(result.permissions).toEqual(existingSettings.permissions);
  });

  it.each([false, true])('writes fresh settings (verbose: %s)', async (verbose) => {
    const outcome = await installSettings(tmpDir, REPO_ROOT, '/fake/devflow', verbose);

    expect(outcome).toEqual({ ok: true, value: 'written' });
    expect(await fsp.readFile(path.join(tmpDir, 'settings.json'), 'utf-8')).toContain('/fake/devflow/scripts/');
    expect(success.mock.calls).toEqual(verbose ? [['Settings configured']] : []);
    expect(warn).not.toHaveBeenCalled();
  });

  it('leaves configured settings unchanged and silent', async () => {
    await installSettings(tmpDir, REPO_ROOT, '/fake/devflow', false);
    const settingsPath = path.join(tmpDir, 'settings.json');
    const before = (await fsp.readFile(settingsPath, 'utf-8')) + '\n';
    await fsp.writeFile(settingsPath, before, 'utf-8');

    const outcome = await installSettings(tmpDir, REPO_ROOT, '/fake/devflow', true);

    expect(outcome).toEqual({ ok: true, value: 'already-configured' });
    expect((await fsp.readFile(settingsPath, 'utf-8')) === before).toBe(true);
    expect(success).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([false, true])('names a settings path that is not a file (verbose: %s)', async (verbose) => {
    await fsp.mkdir(path.join(tmpDir, 'settings.json'));

    const outcome = await installSettings(tmpDir, REPO_ROOT, '/fake/devflow', verbose);

    expect(outcome).toMatchObject({ ok: false, error: { kind: 'failed', cause: { code: expect.stringMatching(/^E[A-Z]+$/) } } });
    expect(warn.mock.calls).toEqual(verbose
      ? [[expect.stringMatching(/settings\.json: E[A-Z]+\. Make sure the file can be read, then run the command again\.$/)]] : []);
    expect(success).not.toHaveBeenCalled();
  });

  it.each([false, true])('reports a failed write (verbose: %s)', async (verbose) => {
    const file = path.join(tmpDir, 'not-a-folder');
    await fsp.writeFile(file, '{}', 'utf-8');

    const outcome = await installSettings(file, REPO_ROOT, '/fake/devflow', verbose);

    const code = process.platform === 'win32' ? 'ENOENT' : 'ENOTDIR';
    expect(outcome).toMatchObject({ ok: false, error: { kind: 'failed', cause: { code } } });
    expect(warn.mock.calls).toEqual(verbose ? [[expect.stringMatching(new RegExp(`^Could not configure settings: .*${code}`))]] : []);
    expect(success).not.toHaveBeenCalled();
  });
});
