import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as p from '@clack/prompts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { refreshProviderState } from '../src/core/provider-refresh.js';
import { launchProviderRefresh, runSessionStart, type SessionStartDeps } from '../src/provider-session-start.js';
import { assertTempHome, TEMP_HOME_PREFIX } from './setup/home-isolation.js';

vi.mock('../src/core/provider-refresh.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/core/provider-refresh.js')>(),
  refreshProviderState: vi.fn(),
}));
vi.mock('@clack/prompts', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

let home: string;
let previousExitCode: typeof process.exitCode;
const refresh = vi.mocked(refreshProviderState);

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  refresh.mockReset().mockResolvedValue('ok');
  home = mkdtempSync(join(tmpdir(), TEMP_HOME_PREFIX));
  assertTempHome(home);
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, 'default-config'));
  previousExitCode = process.exitCode;
  process.exitCode = 0;
});

afterEach(() => {
  process.exitCode = previousExitCode;
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

async function parseProxy(args: string[]) {
  const { proxyCommand } = await import('../src/cli/commands/proxy.js');
  await proxyCommand.exitOverride().parseAsync(args, { from: 'user' });
}

it('accepts the refresh arguments from SessionStart and uses its config directory', async () => {
  const devflowDir = join(home, '.devflow');
  mkdirSync(devflowDir);
  writeFileSync(join(devflowDir, 'proxy.json'), '{"enabled":true}');
  const claudeDir = join(home, 'Session config');
  const spawnRefresh = vi.fn<NonNullable<SessionStartDeps['spawnRefresh']>>(() => ({ once: vi.fn(), unref: vi.fn() }));

  await runSessionStart({ devflowDir, claudeDir, spawnRefresh });
  expect(spawnRefresh).toHaveBeenCalledOnce();
  const args = spawnRefresh.mock.calls[0]?.[1] ?? [];
  expect(args[1]).toBe('proxy');
  await parseProxy(args.slice(2));

  expect(process.exitCode).toBe(0);
  expect(refresh).toHaveBeenCalledExactlyOnceWith(devflowDir, { ifStale: true, claudeDir, beforeRefresh: expect.any(Function) });
  expect(p.log.error).not.toHaveBeenCalled();
  expect(p.log.info).not.toHaveBeenCalled();
});

it('accepts the unthrottled refresh from an agent save and uses its config directory', async () => {
  const devflowDir = join(home, '.devflow');
  const claudeDir = join(home, 'Saved config');
  const spawnRefresh = vi.fn<NonNullable<SessionStartDeps['spawnRefresh']>>(() => ({ once: vi.fn(), unref: vi.fn() }));
  launchProviderRefresh(join(home, 'cli.js'), devflowDir, claudeDir, false, vi.fn(), spawnRefresh);
  const args = spawnRefresh.mock.calls[0]?.[1] ?? [];
  expect(args[1]).toBe('proxy');
  await parseProxy(args.slice(2));
  expect(process.exitCode).toBe(0);
  expect(refresh).toHaveBeenCalledExactlyOnceWith(devflowDir, { ifStale: undefined, claudeDir, beforeRefresh: expect.any(Function) });
});

it.each([
  { args: ['--if-stale'] },
  { args: ['--refresh-state', '--if-stale', '--claude-config-dir', 'relative'] },
  { args: ['--refresh-state', '--claude-config-dir', 'relative'] },
  { args: ['--claude-config-dir', join(tmpdir(), 'client-config')] },
  { args: ['--refresh-state', '--enable'] },
  { args: ['--refresh-state', '--disable'] },
  { args: ['--refresh-state', '--status'] },
  { args: ['--refresh-state', '--port', '5022'] },
])('rejects $args before it checks provider state', async ({ args }) => {
  await parseProxy(args);

  expect(process.exitCode).toBe(1);
  expect(p.log.error).toHaveBeenCalledExactlyOnceWith('Use --refresh-state on its own or with --if-stale.');
  expect(refresh).not.toHaveBeenCalled();
});

it.each([
  ['disabled', 'External model routing is off.'],
  ['ok', 'Provider sign-in states are current.'],
  ['pending', 'Provider check: pending.'],
  ['unknown', 'The routing check state is unknown. Make sure no routing check process remains. Then delete ~/.devflow/.proxy-doctor.json. Run the command again.'],
] as const)('reports the %s result of a manual refresh', async (outcome, message) => {
  refresh.mockResolvedValue(outcome);

  await parseProxy(['--refresh-state']);

  expect(process.exitCode).toBe(0);
  expect(refresh).toHaveBeenCalledExactlyOnceWith(join(home, '.devflow'), {
    ifStale: undefined, claudeDir: join(home, 'default-config'),
  });
  expect(p.log.info).toHaveBeenCalledExactlyOnceWith(message);
});
