import { existsSync, promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeLegacyHookFiles, removeRetiredAmbientFiles, removeRetiredHooks } from '../src/cli/commands/legacy-hooks.js';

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

describe('removeRetiredHooks: the dream worker hook', () => {
  it('removes the hook also on the paths that call only this function, and keeps a hook of the user', () => {
    const user = hook('echo spawn-dream-worker');
    const before = text({ hooks: { SessionStart: [{ hooks: [hook(run('spawn-dream-worker')), user] }] } });

    expect(JSON.parse(removeRetiredHooks(before)).hooks).toEqual({ SessionStart: [{ hooks: [user] }] });
  });
});

const REMOVED_SCRIPTS = [
  'capture-prompt', 'capture-turn', 'capture-question',
  'queue-append', 'ensure-devflow-init', 'curation-move', 'curation-lock',
  'lib/curation-move.cjs', 'lib/curation-store.cjs', 'lib/decisions-format.cjs',
  'lib/render-decisions.cjs', 'lib/safe-path.cjs', 'lib/project-paths.cjs',
  // The usage scanner counted citations in the curation folder.
  'decisions-usage-scan.cjs',
];

describe('removeLegacyHookFiles: the scripts of turn capture and curation', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'df-legacy-hooks-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('removes each script of turn capture and curation, and keeps the other files', async () => {
    const hooksDir = path.join(root, 'scripts', 'hooks');
    await fs.mkdir(path.join(hooksDir, 'lib'), { recursive: true });
    const kept = ['lib/mkdir-lock.cjs', 'lib/tracked-areas.cjs', 'my-hook'];
    for (const name of [...REMOVED_SCRIPTS, ...kept]) {
      await fs.writeFile(path.join(hooksDir, name), 'x\n');
    }

    await removeLegacyHookFiles(root, file => fs.rm(file, { force: true }));

    const left = [
      ...(await fs.readdir(hooksDir)).filter(name => name !== 'lib'),
      ...(await fs.readdir(path.join(hooksDir, 'lib'))).map(name => `lib/${name}`),
    ];
    expect(left.sort()).toEqual(kept);
  });
});

describe('the clean-up lists of hook files', () => {
  const shipped = path.resolve(import.meta.dirname, '../src/assets/scripts/hooks');

  it('name no file that the package ships', async () => {
    const claude = '/claude';
    const devflow = '/devflow';
    const removed: string[] = [];
    const remove = async (file: string): Promise<void> => { removed.push(file); };
    await removeLegacyHookFiles(devflow, remove);
    await removeRetiredAmbientFiles(claude, devflow, remove);
    const names = removed
      .filter(file => file.startsWith(path.join(devflow, 'scripts', 'hooks') + path.sep))
      .map(file => path.relative(path.join(devflow, 'scripts', 'hooks'), file));

    expect(names.length).toBeGreaterThan(REMOVED_SCRIPTS.length);
    expect(names.filter(name => existsSync(path.join(shipped, name)))).toEqual([]);
  });
});
