import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeLegacyHookFiles, removeRetiredHooks } from '../src/cli/commands/legacy-hooks.js';

const DEVFLOW = '/home/u/.devflow';
const run = (marker: string): string => `${DEVFLOW}/scripts/hooks/run-hook ${marker}`;
const hook = (command: string) => ({ type: 'command', command });
const text = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';

/** A user group per event that only mentions a capture marker word. */
const USER_HOOKS = {
  UserPromptSubmit: [{ hooks: [hook('echo capture-prompt')] }],
  Stop: [{ hooks: [hook('/opt/tools/run-hook capture-turn')] }],
  PostToolUse: [{ matcher: 'AskUserQuestion', hooks: [hook('my-capture-question')] }],
};

describe('removeRetiredHooks: the capture hooks', () => {
  it('removes all three capture hooks and keeps the hooks of the user byte for byte', () => {
    const before = text({ hooks: {
      UserPromptSubmit: [...USER_HOOKS.UserPromptSubmit, { hooks: [hook(run('capture-prompt'))] }],
      Stop: [...USER_HOOKS.Stop, { hooks: [hook(run('capture-turn'))] }],
      PostToolUse: [...USER_HOOKS.PostToolUse, { matcher: 'AskUserQuestion', hooks: [hook(run('capture-question'))] }],
    } });

    expect(removeRetiredHooks(before)).toBe(text({ hooks: USER_HOOKS }));
  });

  it('removes only the capture hook from a shared matcher group and keeps the siblings in order', () => {
    const before = text({ hooks: {
      Stop: [{ hooks: [hook('say before'), hook(run('capture-turn')), hook('say after')] }],
      PostToolUse: [{ matcher: 'AskUserQuestion', hooks: [hook(run('capture-question')), hook('my-question-hook')] }],
    } });

    expect(JSON.parse(removeRetiredHooks(before)).hooks).toEqual({
      Stop: [{ hooks: [hook('say before'), hook('say after')] }],
      PostToolUse: [{ matcher: 'AskUserQuestion', hooks: [hook('my-question-hook')] }],
    });
  });

  it.each([
    ['another directory', '/srv/old/.devflow/scripts/hooks/run-hook capture-turn'],
    ['a Windows path', 'C:\\Users\\u\\.devflow\\scripts\\hooks\\run-hook capture-turn'],
  ])('removes a capture hook registered under %s', (_label, command) => {
    const before = text({ hooks: { Stop: [{ hooks: [hook(command)] }] } });

    expect(JSON.parse(removeRetiredHooks(before))).not.toHaveProperty('hooks');
  });

  it('returns the settings unchanged when only the user mentions the markers', () => {
    const before = text({ hooks: USER_HOOKS });

    expect(removeRetiredHooks(before)).toBe(before);
  });
});

describe('removeLegacyHookFiles: the capture hook scripts', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'df-legacy-hooks-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('removes the three capture scripts and keeps a file of the user', async () => {
    const hooksDir = path.join(root, 'scripts', 'hooks');
    await fs.mkdir(hooksDir, { recursive: true });
    for (const name of ['capture-prompt', 'capture-turn', 'capture-question', 'my-hook']) {
      await fs.writeFile(path.join(hooksDir, name), 'x\n');
    }

    await removeLegacyHookFiles(root, file => fs.rm(file, { force: true }));

    expect(await fs.readdir(hooksDir)).toEqual(['my-hook']);
  });
});
