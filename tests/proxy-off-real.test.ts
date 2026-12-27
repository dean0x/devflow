import type { ChildProcess } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as p from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { proxyCommand } from '../src/cli/commands/proxy.js';
import { liveRouteState, verifyRelayIdentity } from '../src/core/relay-identity.js';
import { assertScratchTarget, BIN, freeLoopbackPort, spawnPinnedRelay, stopRelay, waitForPinnedRelay } from './fixtures/pinned-relay.js';

/** The pinned relay keeps its last good config when it refuses a changed one. */
describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('devin off against the pinned relay', () => {
  const originalExitCode = process.exitCode;
  let home: string | undefined;
  let relay: ChildProcess | undefined;
  let port: number;

  const file = (name: string) => join(home!, '.devflow', name);
  const save = async (path: string, content: object) => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, JSON.stringify(content), { mode: 0o600 });
  };
  const output = () => [p.log.info, p.log.warn, p.log.error].flatMap(fn => vi.mocked(fn).mock.calls.flat()).join('\n');
  const state = async () => {
    const listener = await verifyRelayIdentity(port);
    return listener.ok ? liveRouteState(listener.value.health, 'devin') : undefined;
  };

  async function turnDevinOff(): Promise<void> {
    for (const option of proxyCommand.options) proxyCommand.setOptionValue(option.attributeName(), undefined);
    process.exitCode = 0;
    await proxyCommand.parseAsync(['--provider', 'devin', '--off'], { from: 'user' });
  }

  beforeEach(async () => {
    // Use a physical path. The relay refuses sign-in paths through links.
    home = await realpath(await mkdtemp(join(tmpdir(), 'devflow-off-real-')));
    vi.stubEnv('HOME', home);
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude'));
    // The relay and its checks find only these stand-ins, never a program of the user.
    vi.stubEnv('PATH', `${home}:/usr/bin:/bin`);
    for (const program of ['agy', 'devin']) {
      await writeFile(join(home, program), '#!/bin/sh\nexit 1\n');
      await chmod(join(home, program), 0o755);
    }
    port = await freeLoopbackPort();
    assertScratchTarget(home, port);
    await save(join(home, '.claude', 'settings.json'), {});
    await save(file('proxy.json'), { version: 1, enabled: true, port, binPath: BIN, configPath: file('proxy-routing.json') });
    await save(file('proxy-routing.json'), { port });
    for (const level of ['info', 'success', 'warn', 'error'] as const) vi.spyOn(p.log, level).mockImplementation(() => {});
    relay = spawnPinnedRelay(home, file('proxy-routing.json'));
    await waitForPinnedRelay(relay, port);
  }, 12000);

  afterEach(async () => {
    try {
      if (relay !== undefined) await stopRelay(relay);
    } finally {
      relay = undefined;
      process.exitCode = originalExitCode;
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      if (home !== undefined) await rm(home, { recursive: true, force: true });
      home = undefined;
    }
  }, 10000);

  it('says that Devin is still on while the relay refuses the config', async () => {
    await save(file('proxy-routing.json'), { port, unknownKey: true });
    await turnDevinOff();
    expect(await state()).toBe('on');
    expect(process.exitCode).toBe(1);
    expect(p.log.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(
      `Devin is still on. The relay refuses the routing config ${file('proxy-routing.json')}.`));
    expect(output()).not.toMatch(/saved the route as off|next reload|cannot confirm/);
    // The message sends the user to the log for the cause.
    expect(await readFile(file('logs/proxy.log'), 'utf8')).toContain('config');
    expect(JSON.parse(await readFile(file('proxy-routing.json'), 'utf8'))).toHaveProperty('providers.devin.enabled', false);
  }, 30000);

  it('says that the relay reports Devin off after it takes the config', async () => {
    await turnDevinOff();
    expect(await state()).toBe('off');
    expect(process.exitCode).toBe(0);
    expect(output()).toContain('Devin: the running relay reports the route as off.');
  }, 30000);
});
