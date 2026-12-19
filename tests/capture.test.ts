import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  addCaptureHooks,
  removeCaptureHooks,
  hasCaptureHooks,
  countCaptureHooks,
  captureHookState,
  removeCaptureHooksFromSettings,
  type CaptureCleanupIO,
} from '../src/cli/commands/capture.js';
import { writeSettingsFileAtomic } from '../src/core/fs-atomic.js';

describe('addCaptureHooks', () => {
  it('adds all 3 capture hook types to empty settings', () => {
    const result = addCaptureHooks('{}', '/home/user/.devflow');
    const settings = JSON.parse(result);

    expect(settings.hooks.UserPromptSubmit).toHaveLength(1);
    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.PostToolUse).toHaveLength(1);
    expect(settings.hooks.UserPromptSubmit[0].hooks[0].command).toContain('capture-prompt');
    expect(settings.hooks.Stop[0].hooks[0].command).toContain('capture-turn');
    expect(settings.hooks.PostToolUse[0].hooks[0].command).toContain('capture-question');
  });

  it('scopes the PostToolUse entry with matcher: "AskUserQuestion"', () => {
    const result = addCaptureHooks('{}', '/home/user/.devflow');
    const settings = JSON.parse(result);
    expect(settings.hooks.PostToolUse[0].matcher).toBe('AskUserQuestion');
  });

  it('matcher persists through a JSON settings round-trip', () => {
    const first = addCaptureHooks('{}', '/home/user/.devflow');
    // Simulate a settings.json read/write cycle (JSON.stringify -> disk -> JSON.parse)
    const roundTripped = JSON.stringify(JSON.parse(first));
    const parsed = JSON.parse(roundTripped);
    expect(parsed.hooks.PostToolUse[0].matcher).toBe('AskUserQuestion');
  });

  it('is idempotent — calling twice returns identical JSON', () => {
    const first = addCaptureHooks('{}', '/home/user/.devflow');
    const second = addCaptureHooks(first, '/home/user/.devflow');
    expect(second).toBe(first);
  });

  it('adds only missing hooks when partial state (1 hook missing)', () => {
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook capture-prompt', timeout: 10 }] }],
        Stop: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook capture-turn', timeout: 10 }] }],
      },
    });
    const result = addCaptureHooks(input, '/home/user/.devflow');
    const settings = JSON.parse(result);

    expect(settings.hooks.UserPromptSubmit).toHaveLength(1);
    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.PostToolUse).toHaveLength(1);
    expect(settings.hooks.PostToolUse[0].hooks[0].command).toContain('capture-question');
    expect(settings.hooks.PostToolUse[0].matcher).toBe('AskUserQuestion');
  });

  it('preserves existing ambient preamble hook on UserPromptSubmit when adding capture-prompt', () => {
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook preamble' }] }],
      },
    });
    const result = addCaptureHooks(input, '/home/user/.devflow');
    const settings = JSON.parse(result);

    expect(settings.hooks.UserPromptSubmit).toHaveLength(2);
    const commands = settings.hooks.UserPromptSubmit.map((m: { hooks: { command: string }[] }) => m.hooks[0].command);
    expect(commands.some((c: string) => c.includes('preamble'))).toBe(true);
    expect(commands.some((c: string) => c.includes('capture-prompt'))).toBe(true);
  });

  it('creates hooks object if missing', () => {
    const input = JSON.stringify({ statusLine: { type: 'command' } });
    const result = addCaptureHooks(input, '/home/user/.devflow');
    const settings = JSON.parse(result);

    expect(settings.hooks).toBeDefined();
    expect(settings.hooks.Stop).toHaveLength(1);
  });

  it('uses correct devflowDir path in command via run-hook wrapper', () => {
    const result = addCaptureHooks('{}', '/custom/path/.devflow');
    const settings = JSON.parse(result);

    expect(settings.hooks.UserPromptSubmit[0].hooks[0].command).toContain('/custom/path/.devflow/scripts/hooks/run-hook');
    expect(settings.hooks.Stop[0].hooks[0].command).toContain('run-hook');
    expect(settings.hooks.PostToolUse[0].hooks[0].command).toContain('run-hook');
  });

  it('preserves other settings (statusLine, env)', () => {
    const input = JSON.stringify({
      statusLine: { type: 'command', command: 'statusline.sh' },
      env: { SOME_VAR: '1' },
    });
    const result = addCaptureHooks(input, '/home/user/.devflow');
    const settings = JSON.parse(result);

    expect(settings.statusLine.command).toBe('statusline.sh');
    expect(settings.env.SOME_VAR).toBe('1');
  });

  it('sets timeout to 10 for all hooks', () => {
    const result = addCaptureHooks('{}', '/home/user/.devflow');
    const settings = JSON.parse(result);

    expect(settings.hooks.UserPromptSubmit[0].hooks[0].timeout).toBe(10);
    expect(settings.hooks.Stop[0].hooks[0].timeout).toBe(10);
    expect(settings.hooks.PostToolUse[0].hooks[0].timeout).toBe(10);
  });
});

describe('removeCaptureHooks', () => {
  it('removes all 3 capture hook types', () => {
    const withHooks = addCaptureHooks('{}', '/home/user/.devflow');
    const result = removeCaptureHooks(withHooks);
    const settings = JSON.parse(result);

    expect(settings.hooks).toBeUndefined();
  });

  it('preserves ambient preamble on UserPromptSubmit when removing capture-prompt', () => {
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: 'preamble' }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook capture-prompt' }] },
        ],
      },
    });
    const result = removeCaptureHooks(input);
    const settings = JSON.parse(result);

    expect(settings.hooks.UserPromptSubmit).toHaveLength(1);
    expect(settings.hooks.UserPromptSubmit[0].hooks[0].command).toBe('preamble');
  });

  it('preserves memory-worker on Stop when removing capture-turn (adjacent hook, different module)', () => {
    const input = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook capture-turn' }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook memory-worker' }] },
        ],
      },
    });
    const result = removeCaptureHooks(input);
    const settings = JSON.parse(result);

    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.Stop[0].hooks[0].command).toContain('memory-worker');
  });

  it('does not touch legacy dream-dispatch/dream-capture entries — that sweep belongs to memory.ts', () => {
    // capture.ts is a pure always-on registrar (context.ts pattern) with no legacy
    // awareness of its own; the dream-dispatch/dream-capture/dream-evaluate legacy
    // sweep is memory.ts's LEGACY_HOOK_MARKERS responsibility (see memory.test.ts).
    // This test proves removeCaptureHooks coexists safely: it removes only its own
    // current markers and leaves legacy entries untouched for memory.ts to sweep.
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook dream-dispatch', timeout: 10 }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook capture-prompt', timeout: 10 }] },
        ],
        Stop: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook dream-capture', timeout: 10 }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook capture-turn', timeout: 10 }] },
        ],
      },
    });
    const result = removeCaptureHooks(input);
    const settings = JSON.parse(result);

    // Only the current capture-* markers are removed
    expect(settings.hooks.UserPromptSubmit).toHaveLength(1);
    expect(settings.hooks.UserPromptSubmit[0].hooks[0].command).toContain('dream-dispatch');
    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.Stop[0].hooks[0].command).toContain('dream-capture');
  });

  it('is idempotent — safe to call when not present', () => {
    const input = JSON.stringify({
      hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'other.sh' }] }] },
    });
    const result = removeCaptureHooks(input);

    expect(result).toBe(input);
  });

  it('cleans empty hooks object when all arrays removed', () => {
    const withHooks = addCaptureHooks('{}', '/home/user/.devflow');
    const result = removeCaptureHooks(withHooks);
    const settings = JSON.parse(result);

    expect(settings.hooks).toBeUndefined();
  });

  it('accepts a parsed Settings object and does not mutate the original', () => {
    const settings = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook capture-turn', timeout: 10 }] }],
      },
    };
    const result = removeCaptureHooks(settings);
    const parsed = JSON.parse(result);
    expect(parsed.hooks).toBeUndefined();
    // Original must be unchanged
    expect(settings.hooks.Stop).toHaveLength(1);
  });

  it('formats the no-change return identically for object input regardless of whether a change occurred', () => {
    // No capture hooks present, so this is a no-op — but the object-input
    // return must still be pretty-printed with a trailing newline, matching
    // the format used when a change does occur (see the mutating-path test
    // above, which parses via JSON.parse and would mask a formatting drift).
    const settings = { hooks: { Stop: [{ hooks: [{ type: 'command' as const, command: '/path/other-hook', timeout: 10 }] }] } };
    const result = removeCaptureHooks(settings);

    expect(result).toBe(JSON.stringify(settings, null, 2) + '\n');
  });

  it('toggle cycle: enable → disable → enable produces clean state', () => {
    const enabled = addCaptureHooks('{}', '/home/user/.devflow');
    const disabled = removeCaptureHooks(enabled);
    const reEnabled = addCaptureHooks(disabled, '/home/user/.devflow');
    const settings = JSON.parse(reEnabled);

    expect(settings.hooks.UserPromptSubmit).toHaveLength(1);
    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.PostToolUse).toHaveLength(1);
    expect(settings.hooks.PostToolUse[0].matcher).toBe('AskUserQuestion');
  });
});

describe('hasCaptureHooks / countCaptureHooks', () => {
  it('hasCaptureHooks returns true when all 3 present', () => {
    const withHooks = addCaptureHooks('{}', '/home/user/.devflow');
    expect(hasCaptureHooks(withHooks)).toBe(true);
    expect(countCaptureHooks(withHooks)).toBe(3);
  });

  it('hasCaptureHooks returns false when none present', () => {
    expect(hasCaptureHooks('{}')).toBe(false);
    expect(countCaptureHooks('{}')).toBe(0);
  });

  it('returns false/partial-count when only 2 of 3 present', () => {
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook capture-prompt' }] }],
        Stop: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook capture-turn' }] }],
      },
    });
    expect(hasCaptureHooks(input)).toBe(false);
    expect(countCaptureHooks(input)).toBe(2);
  });

  it('accepts a parsed Settings object (not just JSON string)', () => {
    const settings = {
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook capture-prompt', timeout: 10 }] }],
        Stop: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook capture-turn', timeout: 10 }] }],
        PostToolUse: [{ matcher: 'AskUserQuestion', hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook capture-question', timeout: 10 }] }],
      },
    };
    expect(countCaptureHooks(settings)).toBe(3);
    expect(hasCaptureHooks(settings)).toBe(true);
  });
});

/**
 * D-EXACT-HOOK-OWNER: a capture hook is devflow's only when its command ends in
 * `/scripts/hooks/run-hook capture-{prompt,turn,question}`, under any directory.
 * A user's hook that merely contains the marker word is theirs, and removal takes
 * devflow's single hook out of a shared matcher group, keeping the siblings.
 */
describe('capture hook ownership is exact (#391)', () => {
  const DEVFLOW = '/home/user/.devflow';
  const run = (marker: string) => `${DEVFLOW}/scripts/hooks/run-hook ${marker}`;
  /** User groups: every hook mentions a capture marker, none is devflow's. */
  const USER_PROMPT = { hooks: [
    { type: 'command', command: '~/bin/capture-prompt.sh', timeout: 3 },
    { type: 'command', command: 'echo capture-prompt >> /tmp/log' },
    { type: 'command', command: '/opt/tools/run-hook capture-prompt' },
  ] };
  const USER_STOP = { hooks: [
    { type: 'command', command: 'afplay /System/Library/Sounds/Glass.aiff' },
    { type: 'command', command: '~/bin/capture-turn --notify' },
  ] };
  const USER_QUESTION = { matcher: 'AskUserQuestion', hooks: [
    { type: 'command', command: 'my-capture-question-logger' },
  ] };
  const userSettings = (): string => JSON.stringify({
    hooks: { UserPromptSubmit: [USER_PROMPT], Stop: [USER_STOP], PostToolUse: [USER_QUESTION] },
  }, null, 2) + '\n';
  const groups = (json: string, event: string): unknown[] =>
    (JSON.parse(json).hooks?.[event] ?? []) as unknown[];

  it('user hooks that contain a capture marker word are not capture hooks', () => {
    expect(countCaptureHooks(userSettings())).toBe(0);
  });

  it('enable registers devflow\'s three hooks next to the user groups, which stay byte-identical', () => {
    const enabled = addCaptureHooks(userSettings(), DEVFLOW);

    expect(countCaptureHooks(enabled)).toBe(3);
    for (const [event, group, marker] of [
      ['UserPromptSubmit', USER_PROMPT, 'capture-prompt'],
      ['Stop', USER_STOP, 'capture-turn'],
      ['PostToolUse', USER_QUESTION, 'capture-question'],
    ] as const) {
      const registered = groups(enabled, event);
      expect(registered).toHaveLength(2);
      expect(JSON.stringify(registered[0])).toBe(JSON.stringify(group));
      expect((registered[1] as { hooks: { command: string }[] }).hooks[0].command).toBe(run(marker));
    }
  });

  it('disable on settings holding only user groups is a byte-identical no-op', () => {
    const input = userSettings();
    expect(removeCaptureHooks(input)).toBe(input);
  });

  it('enable → disable → init (remove-then-add) never touches the user groups', () => {
    const on = addCaptureHooks(userSettings(), DEVFLOW);
    const off = removeCaptureHooks(on);
    const reinit = addCaptureHooks(removeCaptureHooks(on), DEVFLOW);

    expect(off).toBe(userSettings());
    expect(reinit).toBe(on);
  });

  it('removes only devflow\'s hook from a shared matcher group and keeps the siblings in order', () => {
    const input = JSON.stringify({ hooks: {
      Stop: [{ hooks: [
        { type: 'command', command: 'say before' },
        { type: 'command', command: run('capture-turn'), timeout: 10 },
        { type: 'command', command: 'say after' },
      ] }],
      PostToolUse: [{ matcher: 'AskUserQuestion', hooks: [
        { type: 'command', command: run('capture-question'), timeout: 10 },
        { type: 'command', command: 'my-question-hook' },
      ] }],
    } });

    const settings = JSON.parse(removeCaptureHooks(input));

    expect(settings.hooks.Stop).toEqual([{ hooks: [
      { type: 'command', command: 'say before' },
      { type: 'command', command: 'say after' },
    ] }]);
    expect(settings.hooks.PostToolUse).toEqual([
      { matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: 'my-question-hook' }] },
    ]);
  });

  it.each([
    ['another directory', '/srv/old/.devflow/scripts/hooks/run-hook capture-turn'],
    ['a Windows path', 'C:\\Users\\u\\.devflow\\scripts\\hooks\\run-hook capture-turn'],
  ])('still recognises and removes devflow\'s hook registered under %s', (_label, command) => {
    const input = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } });
    expect(countCaptureHooks(input)).toBe(1);
    expect(JSON.parse(removeCaptureHooks(input)).hooks).toBeUndefined();
  });
});

const INVALID_SETTINGS = '{not json';

describe('captureHookState', () => {
  it('reports invalid JSON as unreadable', () => {
    expect(captureHookState(INVALID_SETTINGS)).toBe('unreadable');
  });

  it('reports no capture when only a user hook mentions a capture marker', () => {
    const text = JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'my-capture-turn' }] }] } });
    expect(captureHookState(text)).toBe('none');
  });

  it.each([
    ['UserPromptSubmit', 'capture-prompt'],
    ['Stop', 'capture-turn'],
    ['PostToolUse', 'capture-question'],
  ])('reports capture as present with only the %s hook', (event, marker) => {
    const text = JSON.stringify({ hooks: { [event]: [{ hooks: [{
      type: 'command', command: `/devflow/scripts/hooks/run-hook ${marker}`,
    }] }] } });
    expect(captureHookState(text)).toBe('present');
  });
});

describe('removeCaptureHooksFromSettings', () => {
  const hook = (command: string) => ({ type: 'command', command });
  const userSettings = JSON.stringify({
    hooks: {
      UserPromptSubmit: [{ hooks: [hook('my-capture-prompt'), hook('/devflow/scripts/hooks/run-hook preamble')] }],
      Stop: [{ hooks: [hook('my-capture-turn'), hook('/devflow/scripts/hooks/run-hook memory-worker')] }],
      PostToolUse: [{ matcher: 'AskUserQuestion', hooks: [hook('my-capture-question')] }],
      SessionStart: [{ hooks: [hook('/devflow/scripts/hooks/run-hook ensure-proxy')] }],
    },
    statusLine: hook('my-hud'),
    env: { PROXY_OPTION: 'keep' },
  }, null, 2) + '\n';
  const original = addCaptureHooks(userSettings, '/devflow');
  const io: CaptureCleanupIO = { readFile: fs.readFile, writeSettings: writeSettingsFileAtomic };
  let dir: string;
  let settingsPath: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-capture-test-'));
    settingsPath = path.join(dir, 'settings.json');
    await fs.writeFile(settingsPath, original);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('removes only devflow capture hooks and keeps every other entry byte-identical', async () => {
    expect(countCaptureHooks(original)).toBe(3);
    expect(await removeCaptureHooksFromSettings(settingsPath, () => true, io)).toBe('removed');
    expect(await fs.readFile(settingsPath, 'utf-8')).toBe(userSettings);
  });

  it('does not write when no capture hook is present', async () => {
    await fs.writeFile(settingsPath, userSettings);
    const writeSettings = vi.fn(io.writeSettings);

    expect(await removeCaptureHooksFromSettings(settingsPath, () => true, { ...io, writeSettings })).toBe('none');
    expect(writeSettings).not.toHaveBeenCalled();
  });

  it('returns read-failed for invalid JSON and leaves the file unchanged', async () => {
    await fs.writeFile(settingsPath, INVALID_SETTINGS);

    expect(await removeCaptureHooksFromSettings(settingsPath, () => true, io)).toBe('read-failed');
    expect(await fs.readFile(settingsPath, 'utf-8')).toBe(INVALID_SETTINGS);
  });

  it('returns read-failed when the read fails and leaves the file unchanged', async () => {
    const readFile = vi.fn<() => Promise<string>>().mockRejectedValue(new Error('read failed'));

    expect(await removeCaptureHooksFromSettings(settingsPath, () => true, { ...io, readFile })).toBe('read-failed');
    expect(await fs.readFile(settingsPath, 'utf-8')).toBe(original);
  });

  it('returns write-failed when the write fails and leaves the file unchanged', async () => {
    const writeSettings = vi.fn<() => Promise<boolean>>().mockRejectedValue(new Error('write failed'));

    expect(await removeCaptureHooksFromSettings(settingsPath, () => true, { ...io, writeSettings })).toBe('write-failed');
    expect(await fs.readFile(settingsPath, 'utf-8')).toBe(original);
  });

  it.each([
    ['the lock is lost before the read', () => false],
    ['the lock check throws before the read', () => { throw new Error('check failed'); }],
  ] as const)('does not read or write when %s', async (_label, canCommit) => {
    const readFile = vi.fn(io.readFile);
    const writeSettings = vi.fn(io.writeSettings);

    expect(await removeCaptureHooksFromSettings(settingsPath, canCommit, { readFile, writeSettings })).toBe('lock-lost');
    expect(readFile).not.toHaveBeenCalled();
    expect(writeSettings).not.toHaveBeenCalled();
  });

  it('does not write when the lock is lost after the read', async () => {
    const canCommit = vi.fn(() => false).mockReturnValueOnce(true);
    const writeSettings = vi.fn(io.writeSettings);

    expect(await removeCaptureHooksFromSettings(settingsPath, canCommit, { ...io, writeSettings })).toBe('lock-lost');
    expect(writeSettings).not.toHaveBeenCalled();
    expect(await fs.readFile(settingsPath, 'utf-8')).toBe(original);
  });

  it('leaves the file unchanged when the lock is lost at the commit check', async () => {
    const canCommit = vi.fn(() => false).mockReturnValueOnce(true).mockReturnValueOnce(true);

    expect(await removeCaptureHooksFromSettings(settingsPath, canCommit, io)).toBe('lock-lost');
    expect(await fs.readFile(settingsPath, 'utf-8')).toBe(original);
    expect(await fs.readdir(dir)).toEqual(['settings.json']);
  });
});
