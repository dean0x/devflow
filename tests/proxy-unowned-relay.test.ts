import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import * as p from '@clack/prompts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { proxyCommand } from '../src/cli/commands/proxy.js';
import * as relayIdentity from '../src/core/relay-identity.js';
import * as relayOwnership from '../src/core/relay-ownership.js';
import { assertTempHome, TEMP_HOME_PREFIX } from './setup/home-isolation.js';

const PORT = 49124;
const OLD_PID = 2_147_483_647;
const LISTENER_PID = 27491;
const NOTICE = 'A relay still answers on port 49124 (pid 27491). Devflow did not start it.';
const PORT_ONLY_NOTICE = 'A relay still answers on port 49124. Devflow did not start it.';
const NOT_RUNNING = 'Relay process was not running.';

let home: string;
let devflowDir: string;
let pidPath: string;
let exitCode: typeof process.exitCode;

async function seedProxyState(enabled: boolean): Promise<void> {
  await fs.writeFile(join(devflowDir, 'proxy.json'), JSON.stringify({ enabled, port: PORT }), { mode: 0o600 });
}

const lines = () => [p.log.info, p.log.warn].flatMap(log => vi.mocked(log).mock.calls
  .map(([line]) => stripVTControlCharacters(line)));

beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(join(tmpdir(), TEMP_HOME_PREFIX)));
  assertTempHome(home);
  devflowDir = join(home, '.devflow');
  pidPath = join(devflowDir, 'proxy.pid');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude'));
  exitCode = process.exitCode;
  process.exitCode = 0;
  await fs.mkdir(devflowDir, { mode: 0o700 });
  await fs.writeFile(pidPath, `${OLD_PID}\n`, { mode: 0o600 });
  vi.spyOn(p.log, 'info').mockImplementation(() => {});
  vi.spyOn(p.log, 'warn').mockImplementation(() => {});
  vi.spyOn(process, 'kill').mockImplementation(pid => {
    if (pid === OLD_PID) throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
    return true;
  });
});

afterEach(async () => {
  for (const option of proxyCommand.options) proxyCommand.setOptionValue(option.attributeName(), undefined);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = exitCode;
  await fs.rm(home, { recursive: true, force: true });
});

function mockListener(listenerPid: number | null) {
  const verify = relayIdentity.verifyRelayIdentity;
  const probe = vi.spyOn(relayIdentity, 'verifyRelayIdentity').mockImplementation(port => verify(port, {
    probeTcp: async () => 'connected',
    httpGet: async () => ({
      ok: true,
      value: JSON.stringify({ name: 'subswitch', version: '0.15.0', pid: LISTENER_PID, nonce: 'a'.repeat(32) }),
    }),
  }));
  const resolvePid = vi.spyOn(relayOwnership, 'realResolveListeningPid').mockResolvedValue(listenerPid);
  return { probe, resolvePid };
}

it.each([[LISTENER_PID, NOTICE], [null, PORT_ONLY_NOTICE]] as const)(
  'disable reports the relay and sends no signal when the listener helper returns %s', async (listenerPid, notice) => {
    await seedProxyState(true);
    const { probe, resolvePid } = mockListener(listenerPid);

    await proxyCommand.parseAsync(['--disable'], { from: 'user' });

    expect(lines()).toContain(`${notice} Devflow left it running.`);
    expect(lines()).not.toContain(NOT_RUNNING);
    expect(probe).toHaveBeenCalledWith(PORT);
    expect(resolvePid).toHaveBeenCalledWith(PORT);
    expect(process.kill).not.toHaveBeenCalled();
    expect(await fs.readFile(pidPath, 'utf8')).toBe(`${OLD_PID}\n`);
    expect(JSON.parse(await fs.readFile(join(devflowDir, 'proxy.json'), 'utf8'))).toMatchObject({ enabled: false, port: PORT });
  },
);

it('status reports the live relay on one line after disable', async () => {
  await seedProxyState(false);
  const { resolvePid } = mockListener(LISTENER_PID);

  await proxyCommand.parseAsync(['--status'], { from: 'user' });

  expect(lines().filter(line => /^(Process:|Relay is still running)/.test(line))).toEqual([`Process: ${NOTICE}`]);
  expect(resolvePid).toHaveBeenCalledWith(PORT);
  expect(process.kill).not.toHaveBeenCalled();
  expect(await fs.readFile(pidPath, 'utf8')).toBe(`${OLD_PID}\n`);
});

it('disable reports not running and removes the dead PID record when the port is closed', async () => {
  await seedProxyState(true);
  vi.spyOn(relayIdentity, 'verifyRelayIdentity').mockResolvedValue({ ok: false, error: 'absent' });
  const resolvePid = vi.spyOn(relayOwnership, 'realResolveListeningPid').mockResolvedValue(LISTENER_PID);

  await proxyCommand.parseAsync(['--disable'], { from: 'user' });

  expect(lines()).toContain(NOT_RUNNING);
  expect(resolvePid).not.toHaveBeenCalled();
  await expect(fs.access(pidPath)).rejects.toMatchObject({ code: 'ENOENT' });
});
