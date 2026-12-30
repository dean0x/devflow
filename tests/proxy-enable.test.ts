import { modelCatalog, modelPayload, modelRow } from './fixtures/model-catalog.js';
import { readProviderState } from '../src/core/provider-state-file.js';
/**
 * Tests for runEnable spawn paths — the TDD anchor for the ARCH-1/REL-1/REL-2/CPLX-2 batch.
 *
 * Tests spawnRelayAndWaitForPort directly via injectable SpawnAndWaitDeps so every
 * relay spawn path is exercised without real processes, sockets, or file I/O:
 *   - adopted=true  — no spawn at all; returns ok:true
 *   - relay never accepts — 50-iteration wait exhausted; returns ok:false (triggers rollback in caller)
 *   - process dies early — isProcessAlive returns false; returns ok:false
 *   - OS-level spawn error (REL-1) — error event fires; returns ok:false without uncaught exception
 *   - port accepts on second probe — returns ok:true
 *   - process dies + port up (EADDRINUSE race adoption) — returns ok:true
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as p from '@clack/prompts';
import * as proxyState from '../src/core/proxy-state.js';
import * as modelDiscovery from '../src/core/model-discovery.js';
import * as doctorJson from '../src/core/doctor-json.js';
import { refreshProviderState } from '../src/core/provider-refresh.js';
import { deriveFallbackRules } from '../src/core/fallback-rules.js';
import * as atomic from '../src/core/fs-atomic.js';
import * as proxyLog from '../src/core/proxy-log.js';
import * as linkedFolder from '../src/targets/claude-code/linked-folder.js';
import { readManifest } from '../src/core/manifest.js';
import { modelCacheDir, writeCache } from '../src/core/cache.js';
import { RELAY_HOLD_FILE } from '../src/core/relay-hold-file.js';
import { verifyRelayIdentity } from '../src/core/relay-identity.js';
import { runSessionStart } from '../src/provider-session-start.js';
import { requireBuiltCli, sandboxEnv } from './helpers.js';
import {
  addProxyHooks,
  proxyCommand,
  spawnRelayAndWaitForPort,
  type SpawnAndWaitDeps,
  type SpawnRelayResult,
} from '../src/cli/commands/proxy.js';

const { spinnerText } = vi.hoisted(() => ({ spinnerText: vi.fn<(message?: string) => void>() }));
vi.mock('@clack/prompts', async importOriginal => ({ ...await importOriginal<typeof p>(), confirm: vi.fn(),
  spinner: () => ({ start: spinnerText, message: spinnerText, stop: spinnerText, clear: vi.fn() }),
}));

const PORT = 49152;
const BIN = '/path/to/relay.js';
const CONFIG = '/home/test/.devflow/proxy-routing.json';
const LOG = '/home/test/.devflow/logs/proxy.log';
const PID_PATH = '/home/test/.devflow/proxy.pid';

/** Build a complete passing set of SpawnAndWaitDeps for customisation. */
function makeSpawnDeps(overrides: Partial<SpawnAndWaitDeps> = {}): SpawnAndWaitDeps {
  return {
    openLog: vi.fn().mockResolvedValue({ fd: 99, close: vi.fn().mockResolvedValue(undefined) }),
    spawnProcess: vi.fn().mockImplementation((_opts: unknown) => ({ pid: 1234 })),
    writePid: vi.fn().mockResolvedValue(undefined),
    sleep: vi.fn().mockResolvedValue(undefined),
    isProcessAlive: vi.fn().mockReturnValue(true),
    tcpConnectable: vi.fn().mockResolvedValue(false), // default: port never accepts
    ...overrides,
  };
}

// Narrow assertion helper so TypeScript narrows the discriminated union.
function assertOk(result: SpawnRelayResult): asserts result is { ok: true } {
  if (!result.ok) throw new Error(`Expected ok:true, got ok:false (reason: ${(result as { ok: false; reason: string }).reason})`);
}
function assertFail(result: SpawnRelayResult): asserts result is { ok: false; reason: string } {
  if (result.ok) throw new Error('Expected ok:false, got ok:true');
}

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('proxy --enable with an installed relay', () => {
  let home: string | undefined;
  let closeAdoptedListener: (() => Promise<void>) | undefined;
  const originalExitCode = process.exitCode;
  const windowEnv = 'CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT';
  const mapping = '{ "version": 1, "agents": { "explore": { "model": "gemini-3-pro" } } }\n';
  const pinnedAgent = '---\nname: Explore\nmodel: gemini-3-pro\neffort: high\n---\n\nbody\n';
  const staleSource = 'devflow-revoked';
  const userRules = { 'custom-z': { target: 'kimi:kimi-k2' }, 'custom-a': { target: 'codex:sol' } };
  const userBlocks = { kimi: { custom: { z: 1, a: 2 } }, gemini: { custom: { y: 3, b: 4 } } };
  const userDataError = 'The routing config has an error in user data.';
  // Readiness took 54 ms. Allow for the 7 s Node startup stall noted in the installed HUD tests.
  const heldRelayReadyMs = 8_000;
  const hudTimeoutMs = 10_000;
  // Each case took under 1 s. Budget for readiness, both HUD calls, and 2 s for the rest.
  const heldRecoveryTimeoutMs = heldRelayReadyMs + 2 * hudTimeoutMs + 2_000;

  afterEach(async () => {
    process.exitCode = originalExitCode;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (home === undefined) return;
    try {
      await closeAdoptedListener?.();
      await fs.writeFile(path.join(home, 'stop'), '');
      const listenerPidPath = path.join(home, 'listener-pid');
      if (existsSync(listenerPidPath)) {
        const pid = Number(await fs.readFile(listenerPidPath, 'utf-8'));
        await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/));
      }
    } finally {
      await fs.rm(home, { recursive: true, force: true });
      home = undefined;
      closeAdoptedListener = undefined;
    }
  });

  function parseProxy(...args: string[]) {
    // Each CLI invocation starts with fresh options.
    for (const option of proxyCommand.options) proxyCommand.setOptionValue(option.attributeName(), undefined);
    return proxyCommand.parseAsync(args, { from: 'user' });
  }

  function listen(server: Server, port = 0): Promise<number> {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string') reject(new Error('no free port'));
        else resolve(address.port);
      });
    });
  }

  function closeListener(server: Server): Promise<void> {
    return new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }

  function runHud(home: string): string {
    const hud = path.join(path.dirname(requireBuiltCli()), 'hud', 'index.js');
    const result = spawnSync(process.execPath, [hud], {
      cwd: home, env: sandboxEnv(home, { PATH: home }),
      input: JSON.stringify({ cwd: home, model: { display_name: 'Test' } }),
      encoding: 'utf-8', timeout: hudTimeoutMs,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Test');
    return result.stdout;
  }

  async function disableHeldRelay(home: string, binPath: string, port: number, agentPath: string) {
    const machineDir = path.join(home, '.devflow');
    const routingPath = path.join(machineDir, 'proxy-routing.json');
    const holdPath = path.join(machineDir, RELAY_HOLD_FILE);
    const readyPath = path.join(home, 'ready');
    const child = spawn(process.execPath, [binPath, 'listen', 'held'], { cwd: home, env: sandboxEnv(home), stdio: 'ignore' });
    await once(child, 'spawn');
    const pid = child.pid;
    if (pid === undefined || pid === process.pid) throw new Error('Expected the PID of a relay child');
    await vi.waitFor(async () => expect(await fs.readFile(readyPath, 'utf-8')).toBe(String(pid)), { timeout: heldRelayReadyMs });

    await fs.writeFile(routingPath, JSON.stringify({ port }));
    await fs.writeFile(path.join(machineDir, 'proxy.json'), JSON.stringify(proxyState.buildProxyState({
      enabled: true, port, binPath, configPath: routingPath,
    })));
    await fs.writeFile(path.join(machineDir, 'proxy.pid'), `${pid}\n`, { mode: 0o600 });
    await fs.writeFile(holdPath, JSON.stringify({ schema: 1, at: Date.now(), pid, running: '0.14.0', count: 1, commands: true }), { mode: 0o600 });
    expect(runHud(home)).toContain('1 held: see devflow agents.');

    await expect(parseProxy('--disable')).resolves.toBe(proxyCommand);
    expect(process.exitCode).toBe(originalExitCode);
    expect(await proxyState.readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: false, port } });
    expect(existsSync(holdPath)).toBe(false);
    expect(child.signalCode).toBe('SIGTERM');
    expect(await fs.readFile(agentPath, 'utf-8')).toContain('model: sonnet\n');
    await fs.unlink(readyPath);
  }

  async function enableWithRelay(
    version: string,
    mode: 'success' | 'detach_fails' | 'no_listener' | 'late' | 'doctor_fails' = 'success',
    options: {
      reportedPid?: string;
      prior?: 'managed' | 'user-env';
      adopted?: boolean;
      restartAfterCandidateCheck?: boolean;
      routingAfterStart?: string;
      health?: 'foreign' | 'unreadable';
      marker?: 'running' | 'reserved-live' | 'reserved-dead';
      settingsBeforeStart?: string;
      settingsAfterStart?: Record<string, unknown>;
      mappingBytes?: string;
      deferredOff?: boolean | 'keep-user-block';
      namedFallback?: boolean;
      healthVersion?: string;
      signedIn?: readonly string[];
      heldCatalog?: 'fresh' | 'stale';
      userBlock?: 'kimi' | 'cursor';
      kimiOff?: true;
      kimiAgent?: true;
      savedOff?: { ids: readonly string[]; routing?: string; linked?: string; content?: string };
      repair?: 'stale' | 'mixed' | 'bad-user' | 'user-only' | 'retry-fails';
      /** The rows that the check gives for Antigravity, Devin and GLM. The default is no row. */
      optIn?: 'not_found' | 'found';
      /** The model line of the installed agent file, with prior routing. */
      installedModel?: string;
      /** The agent folder is a link to a folder outside the install. */
      linkedAgents?: true;
      /** proxy.log is a folder, so nothing can write to it. */
      unwritableLog?: true;
    } = {},
  ) {
    home = await fs.mkdtemp(path.join(tmpdir(), 'proxy-enable-'));
    const machineDir = path.join(home, '.devflow');
    const configDir = path.join(home, 'client-config');
    const binPath = path.join(home, 'fake-relay.cjs');
    const callPath = path.join(home, 'serve.json');
    const logPath = path.join(machineDir, 'logs', 'proxy.log');
    await fs.mkdir(path.dirname(logPath), { recursive: true });
    await fs.mkdir(configDir);
    await fs.writeFile(path.join(configDir, 'settings.json'), options.settingsBeforeStart ?? '{}');
    if (options.marker) {
      const running = options.marker === 'running';
      await fs.writeFile(path.join(machineDir, '.proxy-doctor.json'), JSON.stringify({
        v: 1, token: 'a'.repeat(32), phase: running ? 'running' : 'reserved',
        ownerPid: options.marker === 'reserved-dead' ? 987654321 : process.pid,
        childPid: running ? process.pid : null, at: Date.now(),
      }), { mode: 0o600 });
    }
    if (options.unwritableLog) await fs.mkdir(logPath);
    else await fs.writeFile(logPath, 'original log\n');
    vi.stubEnv('HOME', home);
    vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
    vi.stubEnv('NODE_OPTIONS', '--trace-warnings');
    vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true, value: { binPath, npxWarning: false, version } });
    const discoverExternal = vi.spyOn(modelDiscovery, 'discoverExternalModels').mockResolvedValue({ known: false });
    const discoverClaude = vi.spyOn(modelDiscovery, 'discoverClaudeModels').mockResolvedValue({ known: false });
    const primary = 'claude-sonnet-4-6';
    const named = {
      model: 'sonnet', fallback: ['sol'],
    };
    const claudeCatalog = { known: true, source: 'cache', ids: new Set([primary]), aliasToId: new Map([['sonnet', primary]]) } as const;
    const externalCatalog = modelCatalog([modelRow('codex', 'sol', { resolvedId: 'codex-model' })]);
    const { rules: namedRules, agentSources } = deriveFallbackRules({ agentNames: ['explore'], mapping: { explore: named },
      shippedDefaults: {}, externalCatalog, claudeCatalog, proposedBlocks: new Set(), authorized: new Set(['codex']), providerModes: { codex: 'on' }, installedSources: new Set(),
    });
    const namedSource = agentSources.get('explore') ?? '';
    if (options.namedFallback) {
      discoverExternal.mockResolvedValue(externalCatalog);
      discoverClaude.mockResolvedValue(claudeCatalog);
    }

    let healthReads = 0;
    const makeListener = (nonce: string) => createServer(socket => {
      socket.once('data', () => {
        healthReads++;
        if (healthReads > 1 && options.health === 'unreadable') { socket.destroy(); return; }
        const name = healthReads > 1 && options.health === 'foreign' ? 'other' : 'subswitch';
        const modelRedirects = options.namedFallback && healthReads >= 5
          ? [{ source: namedSource, kind: 'primary', enabled: true, claudeModel: primary, fallbacks: 1 }] : undefined;
        socket.end(`HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n${JSON.stringify({ name, version: options.healthVersion ?? doctorJson.PINNED_RELAY_VERSION, pid: process.pid, nonce, modelRedirects })}`);
      });
    });
    const listener = makeListener('1'.repeat(32));
    const port = await listen(listener);
    if (options.adopted) closeAdoptedListener = () => closeListener(listener);
    else await closeListener(listener);
    if (options.restartAfterCandidateCheck) {
      const runDoctor = doctorJson.runDoctorJson;
      vi.spyOn(doctorJson, 'runDoctorJson').mockImplementationOnce(runDoctor).mockImplementationOnce(async (...args) => {
        const checked = await runDoctor(...args);
        await closeListener(listener);
        closeAdoptedListener = undefined;
        const replacement = makeListener('2'.repeat(32));
        await listen(replacement, port);
        closeAdoptedListener = () => closeListener(replacement);
        return checked;
      });
    }
    expect(port).not.toBe(4141);
    const settingsPath = path.join(configDir, 'settings.json');
    const mappingPath = path.join(machineDir, 'agent-models.json');
    const agentPath = path.join(configDir, 'agents', 'devflow', 'explore.md');
    const priorPort = port === PORT ? PORT + 1 : PORT;
    const env = {
      ANTHROPIC_BASE_URL: proxyState.proxyBaseUrl(options.prior === 'managed' ? priorPort : port),
      [windowEnv]: '1', MY_VAR: 'keep',
    };
    const priorSettings = { env };
    if (options.prior) {
      addProxyHooks(priorSettings, machineDir);
      await fs.writeFile(settingsPath, JSON.stringify(priorSettings));
      await fs.writeFile(path.join(machineDir, 'proxy-routing.json'), '{"providers":{"gemini":{}}}');
    }
    if (options.prior === 'managed') {
      await fs.writeFile(path.join(machineDir, 'proxy.json'), JSON.stringify({ enabled: true, port: priorPort }));
      await fs.writeFile(path.join(machineDir, 'manifest.json'), JSON.stringify({
        version: '1', plugins: [], installedAt: '', updatedAt: '',
        features: { ambient: false, memory: false, curation: false, learning: false, proxy: true },
      }));
      await fs.mkdir(path.dirname(agentPath), { recursive: true });
      await fs.writeFile(agentPath, pinnedAgent.replace('gemini-3-pro', options.installedModel ?? 'gemini-3-pro'));
      await fs.writeFile(mappingPath, options.mappingBytes ?? mapping);
      if (options.linkedAgents) {
        await fs.rename(path.dirname(agentPath), path.join(home, 'linked-agents'));
        await fs.symlink(path.join(home, 'linked-agents'), path.dirname(agentPath));
      }
    }
    const routingPath = path.join(machineDir, 'proxy-routing.json');
    let routingBeforeEnable: string | undefined;
    if (options.kimiAgent) {
      routingBeforeEnable = JSON.stringify({ port, logLevel: 'warn',
        ...(options.userBlock === 'kimi' ? { providers: { kimi: { userKey: true } } } : {}),
      }, null, 2) + '\n';
      await fs.writeFile(routingPath, routingBeforeEnable);
      await fs.mkdir(path.dirname(agentPath), { recursive: true });
      await fs.writeFile(agentPath, pinnedAgent.replace('gemini-3-pro', 'sonnet'));
      await fs.writeFile(mappingPath, JSON.stringify({ version: 1, agents: { explore: { model: 'kimi:fixture' } } }));
      const snapshot = { schema: 1, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null, relayCapable: true,
        providers: [{ id: 'kimi', state: 'signed_in', expiresAt: null, renewable: false, active: options.userBlock === 'kimi' }],
      };
      await fs.writeFile(path.join(machineDir, 'proxy-provider-state.json'), JSON.stringify(snapshot), { mode: 0o600 });
      expect(readProviderState(machineDir)).toEqual({ kind: 'valid', value: snapshot });
    } else if (options.userBlock === 'cursor') {
      await fs.writeFile(routingPath, '{"providers":{"cursor":{"allowPaidModels":true}}}');
    }
    if (options.kimiOff) {
      await fs.writeFile(path.join(machineDir, 'proxy-providers.json'), '{"version":1,"providers":{"kimi":"off"}}', { mode: 0o600 });
    }
    if (options.namedFallback) {
      await fs.writeFile(routingPath, JSON.stringify({ modelRedirects: namedRules }));
      await fs.mkdir(path.dirname(agentPath), { recursive: true });
      await fs.writeFile(agentPath, pinnedAgent.replace('gemini-3-pro', namedSource));
      await fs.writeFile(mappingPath, JSON.stringify({ version: 1, agents: { explore: named } }));
    }
    if (options.deferredOff) {
      await fs.writeFile(routingPath, '{"providers":{"kimi":{"custom":true},"gemini":{"custom":true}}}');
      await parseProxy('--disable');
      await parseProxy('--provider', 'kimi', '--off');
      expect(JSON.parse(await fs.readFile(routingPath, 'utf8'))).toMatchObject({ providers: { kimi: { custom: true } } });
      expect(await fs.readFile(path.join(machineDir, 'proxy-providers.json'), 'utf8')).toContain('"kimi":"off"');
      if (options.deferredOff === 'keep-user-block') {
        await fs.writeFile(routingPath, JSON.stringify({ providers: { kimi: { custom: true } }, modelRedirects: {
          opus: { target: 'kimi:kimi-model' },
          'devflow-old': { primary: 'anthropic', claudeModel: 'claude-sonnet-4-6', fallbacks: [{ target: 'kimi:kimi-model' }] },
        } }));
      }
    }
    /** What the config and settings held at each save of the enabled proxy state. */
    const enabledSaves: { routing: string; settings: string; started: boolean }[] = [];
    if (options.savedOff) {
      await fs.writeFile(path.join(machineDir, 'proxy-providers.json'), options.savedOff.content ?? JSON.stringify({
        version: 1, providers: Object.fromEntries(options.savedOff.ids.map(id => [id, 'off'])),
      }), { mode: 0o600 });
      if (options.savedOff.routing !== undefined) await fs.writeFile(routingPath, options.savedOff.routing);
      if (options.savedOff.linked !== undefined) {
        // Enable accepts a link only if its bytes equal the config that it would write.
        const target = path.join(machineDir, 'linked-routing.json');
        await fs.writeFile(target, proxyState.buildRoutingConfigJson(port, options.savedOff.linked, { preserveFallbackMembers: true }));
        await fs.symlink(target, routingPath);
      }
      const save = proxyState.writeProxyState;
      vi.spyOn(proxyState, 'writeProxyState').mockImplementation(async (dir, state) => {
        if (state.enabled) enabledSaves.push({ routing: await fs.readFile(routingPath, 'utf-8'),
          settings: await fs.readFile(settingsPath, 'utf-8'), started: existsSync(callPath) });
        return save(dir, state);
      });
    }
    const repair = options.repair;
    if (repair !== undefined) {
      const redirects = {
        ...(repair === 'mixed' ? userRules : {}),
        ...(repair === 'bad-user' || repair === 'user-only' ? { 'user-bad': { target: 'missing:model' } } : {}),
        ...(repair === 'user-only' ? {} : {
          [staleSource]: { primary: 'anthropic', claudeModel: 'claude-revoked', fallbacks: [{ target: 'codex:sol' }], enabled: false },
        }),
      };
      routingBeforeEnable = proxyState.buildRoutingConfigJson(port, JSON.stringify({
        providers: repair === 'mixed' ? userBlocks : undefined, modelRedirects: redirects,
      }), { preserveFallbackMembers: true });
      await fs.writeFile(routingPath, routingBeforeEnable);
      await fs.mkdir(path.dirname(agentPath), { recursive: true });
      await fs.writeFile(agentPath, pinnedAgent.replace('gemini-3-pro', staleSource));
      await fs.writeFile(mappingPath, options.mappingBytes ?? JSON.stringify({ version: 1, agents: { explore: named } }));
      discoverClaude.mockResolvedValue(claudeCatalog);
      discoverExternal.mockResolvedValue(externalCatalog);
    }
    const found = options.optIn === 'found';
    const program = found ? 'found' : 'not_found';
    const optInRows = options.optIn === undefined ? [] : [
      { id: 'agy', state: 'not_checked', program },
      { id: 'devin', state: found ? 'signed_in' : 'signed_out', program },
      { id: 'zai', state: found ? 'signed_in' : 'signed_out' },
    ].map(row => ({ ...row, expiresAt: null, renewable: false }));
    const readyPath = path.join(home, 'ready');
    const doctorCalls = path.join(home, 'doctor-calls');
    const finishedPath = path.join(home, 'launcher-finished');
    await fs.writeFile(binPath, `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      const mode = ${JSON.stringify(mode)};
      const readyPath = ${JSON.stringify(readyPath)};
      if (args[0] === '--version') return console.log(${JSON.stringify(version)});
      const redirects = () => JSON.parse(fs.readFileSync(process.env.SUBSWITCH_CONFIG, 'utf8')).modelRedirects ?? {};
      if (args[0] === 'doctor') {
        const settings = ${JSON.stringify(options.settingsAfterStart)};
        if (settings) fs.writeFileSync(${JSON.stringify(settingsPath)}, JSON.stringify(settings));
        fs.appendFileSync(${JSON.stringify(doctorCalls)}, JSON.stringify(args) + '\\n');
        if (mode === 'doctor_fails') { process.exitCode = 1; return; }
        if (${JSON.stringify(repair)} !== undefined) {
          const rules = redirects();
          if (rules[${JSON.stringify(staleSource)}] || rules['user-bad']) { process.exitCode = 2; return; }
          if (${JSON.stringify(repair)} === 'retry-fails') { process.exitCode = 1; return; }
        }
        const signedIn = ${JSON.stringify(options.signedIn ?? (options.namedFallback ? ['codex'] : []))};
        console.log(JSON.stringify({ schema: 1, version: ${JSON.stringify(doctorJson.PINNED_RELAY_VERSION)}, checkedAt: '2026-12-05T10:00:00.000Z',
          providers: ['codex', 'kimi', 'gemini', 'cursor'].map(id => ({ id, state: signedIn.includes(id) ? 'signed_in' : 'signed_out', expiresAt: null, renewable: false }))
            .concat(${JSON.stringify(optInRows)}),
        }));
        return;
      }
      if (args[0] === 'serve') {
        if (${JSON.stringify(repair)} === 'stale' && redirects()[${JSON.stringify(staleSource)}]) {
          process.exitCode = 2;
          return;
        }
        fs.writeFileSync(${JSON.stringify(callPath)}, JSON.stringify({ args, cwd: process.cwd(), pid: process.pid,
          config: process.env.SUBSWITCH_CONFIG, nodeOptions: process.env.NODE_OPTIONS ?? null,
          blocks: JSON.parse(fs.readFileSync(process.env.SUBSWITCH_CONFIG, 'utf8')).providers }));
        const routingAfterStart = ${JSON.stringify(options.routingAfterStart)};
        if (routingAfterStart !== undefined) {
          const config = process.env.SUBSWITCH_CONFIG;
          fs.writeFileSync(config + '.replacement', routingAfterStart);
          fs.renameSync(config + '.replacement', config);
        }
        if (!args.includes('--detach')) console.log('legacy start output');
        else {
          if (mode === 'detach_fails') {
            console.error('subswitch: child_exited\\n\\x1b[31mport is not free ' + 'x'.repeat(5000));
            process.exitCode = 1;
            return;
          }
          if (mode === 'no_listener') return;
          if (mode === 'late') {
            setTimeout(() => fs.writeFileSync(${JSON.stringify(finishedPath)}, ''), 2500);
            return;
          }
          const child = require('node:child_process').spawn(process.execPath, [__filename, 'listen'], {
            detached: true, stdio: ['ignore', 'ignore', 'ignore'],
          });
          child.unref();
          let attempts = 0;
          const wait = setInterval(() => {
            const ready = fs.existsSync(readyPath);
            if (!ready && ++attempts < 200) return;
            clearInterval(wait);
            if (!ready) { process.exitCode = 1; return; }
            const printedPid = ${JSON.stringify(options.reportedPid)} ?? String(child.pid);
            if (printedPid) console.log(printedPid);
          }, 10);
          console.error('launch diagnostic');
          return;
        }
      }
      const stopPath = ${JSON.stringify(path.join(home, 'stop'))};
      const home = ${JSON.stringify(home)};
      const shouldStop = () => fs.existsSync(stopPath) || !fs.existsSync(home);
      if (shouldStop()) return;
      fs.writeFileSync(${JSON.stringify(path.join(home, 'listener-pid'))}, String(process.pid));
      const nonce = require('node:crypto').randomBytes(16).toString('hex');
      const liveVersion = args[1] === 'held' ? '0.14.0' : ${JSON.stringify(doctorJson.PINNED_RELAY_VERSION)};
      const server = require('node:net').createServer((socket) => socket.once('data', () => {
        const name = ${JSON.stringify(options.health)} === 'foreign' ? 'other' : 'subswitch';
        socket.end('HTTP/1.1 200 OK\\r\\nConnection: close\\r\\n\\r\\n' + JSON.stringify({ name, version: liveVersion, pid: process.pid, nonce }));
      })).listen(${port}, '127.0.0.1', () => fs.writeFileSync(readyPath, String(process.pid)));
      const stop = setInterval(() => { if (shouldStop()) server.close(); }, 20);
      const deadline = setTimeout(() => server.close(), 10000);
      server.once('close', () => { clearInterval(stop); clearTimeout(deadline); });
    `);
    if (options.heldCatalog !== undefined) {
      const isStale = options.heldCatalog === 'stale';
      const cachedModel = isStale ? 'old-line' : 'sol';
      const cacheDir = modelCacheDir(machineDir);
      await writeCache(cacheDir, `external-models-v2-${version}`, JSON.stringify(modelPayload([modelRow('codex', cachedModel)])),
        60_000, isStale ? Date.now() - 120_000 : undefined);
      if (isStale) discoverExternal.mockResolvedValue({ ...externalCatalog, source: 'live' });
      await fs.mkdir(path.dirname(agentPath), { recursive: true });
      await fs.writeFile(agentPath, pinnedAgent.replace('gemini-3-pro', 'sonnet'));
      await fs.writeFile(mappingPath, JSON.stringify({ version: 1, agents: { explore: { model: 'sol', provider: 'codex' } } }));
      await disableHeldRelay(home, binPath, port, agentPath);
      expect(modelDiscovery.getExternalModelsCached(cacheDir, version)).toMatchObject({
        known: true, source: isStale ? 'stale-cache' : 'cache', subswitchVersion: version,
        bareLines: new Map([[cachedModel, expect.objectContaining({ provider: 'codex' })]]),
      });
    }
    const settingsBeforeEnable = await fs.readFile(settingsPath, 'utf-8');
    const enable = options.heldCatalog === undefined ? parseProxy('--enable', '--port', String(port)) : parseProxy('--enable');
    if (mode === 'late') {
      await vi.waitFor(() => expect(existsSync(callPath)).toBe(true));
      await vi.advanceTimersByTimeAsync(12_000);
    }
    await expect(enable).resolves.toBe(proxyCommand);
    const call = existsSync(callPath) ? JSON.parse(await fs.readFile(callPath, 'utf-8')) : undefined;
    const log = options.unwritableLog ? '' : await fs.readFile(logPath, 'utf-8');
    const pid = await fs.readFile(path.join(machineDir, 'proxy.pid'), 'utf-8').catch(() => '');
    return {
      machineDir, port, call, log, pid, finishedPath, priorPort, settingsPath, settingsBeforeEnable, healthReads,
      doctorCalls: await fs.readFile(doctorCalls, 'utf-8').catch(() => ''),
      settingsBytes: await fs.readFile(settingsPath, 'utf-8'),
      routingBeforeEnable, routingBytes: await fs.readFile(routingPath, 'utf-8'), enabledSaves,
      agent: await fs.readFile(agentPath, 'utf-8').catch(() => undefined),
      mappingBytes: await fs.readFile(mappingPath, 'utf-8').catch(() => undefined),
    };
  }

  async function expectManifestAndAgentsOff(result: Awaited<ReturnType<typeof enableWithRelay>>, expectedMapping = mapping) {
    expect(await readManifest(result.machineDir)).toMatchObject({ features: { proxy: false } });
    expect(result.agent).toEqual(pinnedAgent.replace('gemini-3-pro', 'sonnet'));
    expect(result.mappingBytes).toBe(expectedMapping);
  }

  async function expectRoutingOff(result: Awaited<ReturnType<typeof enableWithRelay>>, expectedMapping = mapping) {
    expect(process.exitCode).toBe(1);
    expect(await proxyState.readProxyState(result.machineDir)).toMatchObject({ ok: true, value: { enabled: false } });
    await expectManifestAndAgentsOff(result, expectedMapping);
  }

  it('prints the picture notice before relay start and keeps the claim on disable', async () => {
    const atNotice = vi.fn(() => home !== undefined && existsSync(path.join(home, 'serve.json')));
    vi.spyOn(p.log, 'warn').mockImplementation(message => {
      if (message.startsWith('External model routing now sends pictures')) atNotice();
    });
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION);
    expect(result.call).toBeDefined();
    expect(atNotice).toHaveBeenCalledOnce();
    expect(atNotice).toHaveReturnedWith(false);
    await parseProxy('--disable');
    expect(existsSync(path.join(result.machineDir, '.proxy-notice-seen', 'codex-pictures-v1'))).toBe(true);
  });

  it('resets an agent file that names the removed Cursor route before the relay start', async () => {
    const mappingBytes = '{"version":1,"agents":{"explore":{"model":"cursor:grok-4.5"}}}';
    const atNotice: string[] = [];
    vi.spyOn(p.log, 'warn').mockImplementation(message => {
      if (home === undefined || !message.startsWith('External model routing no longer offers Cursor')) return;
      expect(existsSync(path.join(home, 'serve.json'))).toBe(false);
      atNotice.push(readFileSync(path.join(home, 'client-config', 'agents', 'devflow', 'explore.md'), 'utf8'));
    });
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success',
      { prior: 'managed', installedModel: 'cursor:grok-4.5', mappingBytes });
    const shipped = pinnedAgent.replace('gemini-3-pro', 'sonnet');
    expect(atNotice).toEqual([shipped]);
    expect(result.call).toBeDefined();
    expect(result.agent).toBe(shipped);
    expect(result.mappingBytes).toBe(mappingBytes);
  });

  it('does not start the relay if a file that names the removed Cursor route cannot be reset', async () => {
    vi.spyOn(linkedFolder, 'writeFileReplacingLink').mockRejectedValueOnce(new Error('agent write failed'));
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { prior: 'managed', installedModel: 'grok' });
    expect(result.call).toBeUndefined();
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('agent write failed'));
    await expectRoutingOff(result);
  });

  it.each([['opus', true], ['grok', false]])('with a linked agent folder and an installed %s, starts the relay: %s', async (installedModel, starts) => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { prior: 'managed', installedModel, linkedAgents: true });
    expect(result.call !== undefined).toBe(starts);
    expect(await proxyState.readProxyState(result.machineDir)).toMatchObject({ ok: true, value: { enabled: starts } });
    expect(error.mock.calls.flat().some(text => text.includes('names the removed Cursor route'))).toBe(!starts);
    expect(result.agent).toBe(pinnedAgent.replace('gemini-3-pro', installedModel));
  });

  it('provisions signed-in Kimi but not Gemini or Cursor on enable (TP-51)', async () => {
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { signedIn: ['kimi', 'gemini', 'cursor'] });
    expect(process.exitCode).not.toBe(1);
    expect(JSON.parse(result.routingBytes).providers).toEqual({ kimi: {} });
    expect(readProviderState(result.machineDir)).toMatchObject({ kind: 'valid', value: { relayCapable: true } });
  });

  it('does not provision a signed-in Kimi provider in stored off on enable', async () => {
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { signedIn: ['kimi'], kimiOff: true });
    expect(process.exitCode).not.toBe(1);
    expect(JSON.parse(result.routingBytes)).not.toHaveProperty('providers.kimi');
  });

  it('keeps an old Cursor block on enable', async () => {
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { signedIn: ['kimi', 'cursor'], userBlock: 'cursor' });
    expect(process.exitCode).not.toBe(1);
    expect(JSON.parse(result.routingBytes).providers).toEqual({ kimi: {}, cursor: { allowPaidModels: true } });
    expect(readProviderState(result.machineDir)).toMatchObject({ kind: 'valid', value: { relayCapable: true } });
  });

  it.each([
    ['0.13.9', false], ['0.14.0', false], ['0.14.0', true],
  ] as const)('keeps routing and agent bytes on enable at %s (existing Kimi block: %s)', async (healthVersion, existing) => {
    const warn = vi.spyOn(p.log, 'warn').mockImplementation(() => {});
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', {
      kimiAgent: true, signedIn: ['kimi'], adopted: true, healthVersion, ...(existing ? { userBlock: 'kimi' as const } : {}),
    });
    expect(process.exitCode).not.toBe(1);
    expect({ routing: result.routingBytes, agent: result.agent }).toEqual({
      routing: result.routingBeforeEnable, agent: pinnedAgent.replace('gemini-3-pro', 'sonnet'),
    });
    const state = readProviderState(result.machineDir);
    expect(state).toMatchObject({ kind: 'valid', value: { checkStatus: 'ok', providers: expect.arrayContaining([
      expect.objectContaining({ id: 'kimi', state: 'signed_in', active: existing }),
    ]) } });
    expect(state).not.toHaveProperty('value.relayCapable');
    // This listener has no PID record, and Devflow did not start it. Disable could not stop it, so the text gives the step.
    const warnings = warn.mock.calls.flat();
    expect(warnings.filter(line => line.includes('Restart external model routing:'))).toEqual([]);
    expect(warnings.filter(line => line.includes(`To stop it: kill ${process.pid}.`))).toHaveLength(1);
  });

  it.each(['link', 'directory', 'wrong root', 'malformed lock'])('refuses enable before preflight for %s', async (kind) => {
    home = await fs.mkdtemp(path.join(tmpdir(), 'proxy-enable-refusal-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, 'client-config'));
    const machineDir = path.join(home, '.devflow');
    const config = path.join(machineDir, 'proxy-routing.json');
    const target = path.join(home, 'target');
    await fs.mkdir(machineDir);
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const preflight = vi.spyOn(proxyState, 'resolveProxyBin');
    if (kind === 'link') {
      await fs.writeFile(target, '{"port":5021}');
      await fs.symlink(target, config);
    } else if (kind === 'directory') {
      await fs.mkdir(config);
    } else if (kind === 'wrong root') {
      await fs.writeFile(config, '[]');
    } else {
      const lock = path.join(machineDir, '.proxy-update.lock');
      await fs.mkdir(lock);
      await fs.writeFile(path.join(lock, 'holder'), 'invalid', { mode: 0o600 });
    }

    await parseProxy('--enable', '--port', '5022');
    expect(process.exitCode).toBe(1);
    expect(preflight).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith({
      link: 'Replace the routing-config link with a regular file.',
      directory: 'Cannot read the routing config. No change was made.',
      'wrong root': 'Cannot parse the routing config. No change was made.',
      'malformed lock': 'Devflow cannot verify the update lock. No change was made.',
    }[kind]);
    if (kind === 'link') {
      expect(await fs.readlink(config)).toBe(target);
      expect(await fs.readFile(target, 'utf8')).toBe('{"port":5021}');
    } else if (kind === 'directory') {
      expect((await fs.lstat(config)).isDirectory()).toBe(true);
    } else if (kind === 'wrong root') {
      expect(await fs.readFile(config, 'utf8')).toBe('[]');
    } else {
      expect(existsSync(config)).toBe(false);
    }
  });

  it.each(['relay v0.9.0', '0.10.0', '1.0.0'])('starts with detach for version %s and records the relay PID', async (version) => {
    const { machineDir, port, call, log, pid } = await enableWithRelay(version);
    expect(call).toMatchObject({
      args: ['serve', '--detach', '--port', String(port)], cwd: await fs.realpath(machineDir),
      config: path.join(machineDir, 'proxy-routing.json'), nodeOptions: null,
    });
    expect(pid).toMatch(/^[1-9][0-9]*$/);
    expect(pid).not.toBe(String(call.pid));
    expect(log).toBe('original log\n');
    expect(process.exitCode).toBe(originalExitCode);
  });

  it.each(['0.8.0', '0.8.9', 'unparseable', ''])('keeps the legacy start for version %j', async (version) => {
    const { machineDir, call, log, pid } = await enableWithRelay(version);
    expect(call.args).toEqual(['serve']);
    expect(call.cwd).not.toBe(machineDir);
    expect(pid).toBe(`${call.pid}\n${JSON.stringify(call.config)}\n`);
    expect(log).toBe('original log\nlegacy start output\n');
    expect(process.exitCode).toBe(originalExitCode);
  });

  it('fails enable and restores disabled state when detach fails', async () => {
    const { machineDir, pid } = await enableWithRelay('1.0.0', 'detach_fails');
    expect(process.exitCode).toBe(1);
    expect(await proxyState.readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: false } });
    expect(pid).toBe('');
  });

  it('writes the output of the failed launcher to the log that the message names', async () => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const { machineDir, log } = await enableWithRelay('1.0.0', 'detach_fails');
    expect(error.mock.calls).toEqual([[expect.stringContaining(path.join(machineDir, 'logs', 'proxy.log'))]]);
    // One bounded line, with no control characters from the launcher.
    expect(log).toMatch(/^original log\n\[proxy enable\] relay start failed: launcher exit 1: subswitch: child_exited +\[31mport is not free x+\n$/);
    expect(log.length).toBeLessThan(2200);
  });

  it.each([
    ['the launcher', '1.0.0', 'launcher exit 1: subswitch: child_exited'],
    ['the legacy start', '0.8.9', 'EISDIR'],
  ])('shows the reason itself when it cannot write the log (%s)', async (_label, version, reason) => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    await enableWithRelay(version, 'detach_fails', { unwritableLog: true });
    expect(process.exitCode).toBe(1);
    expect(error.mock.calls).toEqual([[expect.stringContaining(`Proxy failed to start: ${reason}`)]]);
    expect(error.mock.calls.join()).not.toContain('check ');
  });

  it.each([['nonnumeric PID', 'not-a-pid'], ['empty stdout', '']])(
    'enables a ready relay without a PID file for %s', async (_label, reportedPid) => {
      const { pid } = await enableWithRelay('0.9.0', 'success', { reportedPid });
      expect(process.exitCode).toBe(originalExitCode);
      expect(pid).toBe('');
    },
  );

  it('restores disabled state if detach exits 0 but the port stays down', async () => {
    const { machineDir, log, port } = await enableWithRelay('0.9.0', 'no_listener');
    expect(process.exitCode).toBe(1);
    expect(await proxyState.readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: false } });
    expect(log).toBe(`original log\n[proxy enable] relay start failed: launcher exit 0, but port ${port} does not answer\n`);
  });

  it('stops the launcher at its deadline and restores disabled state', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { machineDir, call, finishedPath, log } = await enableWithRelay('0.9.0', 'late');
    expect(process.exitCode).toBe(1);
    expect(log).toBe('original log\n[proxy enable] relay start failed: launcher did not finish in 12 s\n');
    expect(await proxyState.readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: false } });
    await vi.waitFor(() => expect(() => process.kill(call.pid, 0)).toThrow(/ESRCH/));
    expect(existsSync(finishedPath)).toBe(false);
  });

  it('checks the adopted relay and uses one live doctor plus the changed candidate check', async () => {
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { adopted: true });
    expect(result.healthReads).toBe(6);
    expect(result.doctorCalls).toBe('["doctor","--json"]\n'.repeat(2));
    expect(readProviderState(result.machineDir)).toMatchObject({ kind: 'valid', value: { checkStatus: 'ok' } });
    expect(process.exitCode).toBe(originalExitCode);
    expect(await proxyState.readProxyState(result.machineDir)).toMatchObject({ ok: true, value: { enabled: true } });
  });

  it.each(['foreign', 'unreadable'] as const)('rolls back an adopted relay after a %s second health check', async (health) => {
    const kill = vi.spyOn(process, 'kill');
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { adopted: true, health, prior: 'managed' });
    expect(result.healthReads).toBe(2);
    expect(result.doctorCalls).toBe('');
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    expect(kill).not.toHaveBeenCalled();
    await expectRoutingOff(result);
  });

  it('does not signal a detached listener that fails the identity check', async () => {
    const kill = vi.spyOn(process, 'kill');
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { health: 'foreign', prior: 'managed' });
    expect(result.doctorCalls).toBe('');
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    expect(kill).not.toHaveBeenCalledWith(Number(result.pid), 'SIGTERM');
    await expectRoutingOff(result);
  });

  const busyCheck = 'A routing check from an earlier run is still running; run the command again after it ends.';
  it.each([
    ['running', busyCheck],
    ['reserved-live', busyCheck],
    ['reserved-dead', 'The routing check state is unknown. Make sure no routing check process remains. Then delete ~/.devflow/.proxy-doctor.json. Run the command again.'],
  ] as const)('does not start another check and reports the %s marker', async (marker, message) => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { adopted: true, marker, prior: 'managed' });
    expect(result.doctorCalls).toBe('');
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    expect(error).toHaveBeenCalledWith(expect.stringContaining(message));
    await expectRoutingOff(result);
  });

  it('disables prior routing after a doctor failure without stopping the PID from detach', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay('0.9.0', 'doctor_fails', { prior: 'managed' });

    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    await expectRoutingOff(result);
    expect(result.pid).toMatch(/^[1-9][0-9]*$/);
    expect(kill).not.toHaveBeenCalledWith(Number(result.pid), 'SIGTERM');
    expect(error).toHaveBeenCalledWith(expect.stringContaining(`A relay may still listen on port ${result.port}. Check that port before you retry.`));
  });

  it('keeps the managed port through failed retries so disable removes the earlier URL', async () => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay('0.9.0', 'detach_fails', { prior: 'managed' });
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    expect(await proxyState.readProxyState(result.machineDir)).toMatchObject({ ok: true, value: { enabled: false, port: result.priorPort } });
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Run `devflow proxy --disable` to remove the previous routing settings.'));

    process.exitCode = originalExitCode;
    await parseProxy('--enable', '--port', String(result.port));
    expect(process.exitCode).toBe(1);
    expect(await fs.readFile(result.settingsPath, 'utf-8')).toBe(result.settingsBeforeEnable);
    expect(await proxyState.readProxyState(result.machineDir)).toMatchObject({ ok: true, value: { enabled: false, port: result.priorPort } });

    process.exitCode = originalExitCode;
    await parseProxy('--disable');
    expect(process.exitCode).toBe(originalExitCode);
    expect(JSON.parse(await fs.readFile(result.settingsPath, 'utf-8')).env).toEqual({ MY_VAR: 'keep' });
  });

  it('keeps user env after a doctor failure on first enable', async () => {
    const result = await enableWithRelay('0.9.0', 'doctor_fails', { prior: 'user-env' });

    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    expect(result.mappingBytes).toBeUndefined();
    expect(process.exitCode).toBe(1);
    expect(await proxyState.readProxyState(result.machineDir)).toMatchObject({ ok: true, value: { enabled: false } });
  });

  it('keeps the user gateway value after two failed enables', async () => {
    const { machineDir, port, settingsBeforeEnable, settingsPath } = await enableWithRelay('0.9.0', 'detach_fails', { prior: 'user-env' });
    expect(process.exitCode).toBe(1);
    expect(await proxyState.readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: false, port } });

    process.exitCode = originalExitCode;
    await parseProxy('--enable', '--port', String(port));

    expect(process.exitCode).toBe(1);
    expect(await fs.readFile(settingsPath, 'utf-8')).toBe(settingsBeforeEnable);
  });

  it('refuses an env array before it writes proxy state or starts the relay', async () => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay('0.9.0', 'success', { settingsBeforeStart: '{ "env": [] }\n' });

    expect(process.exitCode).toBe(1);
    expect(error).toHaveBeenCalledWith('settings.json is malformed — fix it before enabling the proxy');
    expect(existsSync(path.join(result.machineDir, 'proxy.json'))).toBe(false);
    expect(result.call).toBeUndefined();
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
  });

  it('disables prior routing after a rejected relay start', async () => {
    vi.spyOn(proxyLog, 'openProxyLog').mockRejectedValueOnce(new Error('cannot open relay log'));
    const result = await enableWithRelay('0.8.9', 'success', { prior: 'managed' });

    expect(result.call).toBeUndefined();
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    expect(result.log).toContain('[proxy enable] relay start failed: cannot open relay log\n');
    await expectRoutingOff(result);
  });

  it('disables prior routing after a spawn failure', async () => {
    const result = await enableWithRelay('0.9.0', 'detach_fails', { prior: 'managed' });

    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    await expectRoutingOff(result);
  });

  it('disables prior routing after a settings write failure', async () => {
    vi.spyOn(atomic, 'writeSettingsFileAtomic').mockRejectedValueOnce(new Error('settings write failed'));
    const result = await enableWithRelay('0.8.9', 'success', { prior: 'managed' });

    await vi.waitFor(() => expect(() => process.kill(result.call.pid, 0)).toThrow(/ESRCH/));
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    await expectRoutingOff(result);
  });

  it.each([
    ['a new gateway', {
      env: { ANTHROPIC_BASE_URL: 'https://gateway.example.invalid' },
      hooks: { SessionStart: [{ hooks: [null] }] },
    }],
    ['an env array', { env: ['keep'] }],
    ['a hooks array', { hooks: ['keep'] }],
    ['a null hook entry', { hooks: { SessionStart: [{ hooks: [null] }] } }],
  ] as const)('preserves settings and rolls back when %s appears after preflight', async (_label, settingsAfterStart) => {
    const result = await enableWithRelay('0.9.0', 'success', { prior: 'managed', settingsAfterStart });
    expect(result.settingsBytes).toBe(JSON.stringify(settingsAfterStart));
    await expectRoutingOff(result);
  });

  it('disables prior routing after a doctor failure without stopping an adopted relay', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay('0.9.0', 'doctor_fails', { prior: 'managed', adopted: true });

    expect(kill).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining(`A relay may still listen on port ${result.port}. Check that port before you retry.`));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Routing verification failed. See '));
    expect(error.mock.calls.flat().join('\n')).not.toContain('Sign in');
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    await expectRoutingOff(result);
  });

  it.each([true, false])('reports the settings write failure once when adopted is %s', async (adopted) => {
    vi.spyOn(atomic, 'writeSettingsFileAtomic').mockRejectedValue(new Error('settings write failed'));
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay('0.9.0', 'success', { prior: 'managed', adopted });

    expect(kill).not.toHaveBeenCalled();
    expect(error.mock.calls).toHaveLength(1);
    expect(error.mock.calls[0][0]).toContain('Could not write settings.json: settings write failed');
    expect(error.mock.calls[0][0]).toContain(`A relay may still listen on port ${result.port}. Check that port before you retry.`);
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    await expectRoutingOff(result);
  });

  it('reports both the settings write failure and the state rollback failure', async () => {
    const writeState = proxyState.writeProxyState;
    vi.spyOn(proxyState, 'writeProxyState').mockImplementationOnce(writeState)
      .mockResolvedValueOnce({ ok: false, error: 'state write failed' });
    vi.spyOn(atomic, 'writeSettingsFileAtomic').mockRejectedValueOnce(new Error('settings write failed'));
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});

    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { prior: 'managed', adopted: true });

    expect(process.exitCode).toBe(1);
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(
      /^Could not write settings\.json: settings write failed\nCould not complete proxy rollback\.[^\n]*\nProxy state: state write failed(?:\n|$)/,
    ));
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    await expectManifestAndAgentsOff(result);
  });

  it('reports a state rollback failure once and still restores the manifest and agent', async () => {
    const writeState = proxyState.writeProxyState;
    vi.spyOn(proxyState, 'writeProxyState').mockImplementationOnce(writeState)
      .mockResolvedValueOnce({ ok: false, error: 'state write failed' });
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay('0.9.0', 'detach_fails', { prior: 'managed' });

    expect(process.exitCode).toBe(1);
    expect(await proxyState.readProxyState(result.machineDir)).toMatchObject({ ok: true, value: { enabled: true, port: result.port } });
    await expectManifestAndAgentsOff(result);
    expect(error.mock.calls).toHaveLength(1);
    const message = error.mock.calls[0][0];
    expect(message.match(/Could not complete proxy rollback\./g)).toHaveLength(1);
    expect(message).toContain('state write failed');
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
  });

  it('restores routing without a rollback failure when it drops an invalid memory entry', async () => {
    const mappingBytes = '{"version":1,"agents":{"explore":{"model":"gemini-3-pro"},"memory":{"model":"cursor:composer-2.5"}}}';
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay('0.9.0', 'detach_fails', { prior: 'managed', mappingBytes });

    await expectRoutingOff(result, mappingBytes);
    expect(error.mock.calls).toEqual([[expect.stringContaining('Proxy failed to start')]]);
    expect(error.mock.calls[0][0]).not.toContain('Could not complete proxy rollback');
  });

  it('applies a deferred off before start and preserves the other user block', async () => {
    const info = vi.spyOn(p.log, 'info').mockImplementation(() => {});
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { deferredOff: true });
    expect(process.exitCode).toBe(originalExitCode);
    expect(result.call?.blocks).toEqual({ gemini: { custom: true } });
    expect(info.mock.calls.flat().join('\n')).toContain('Saved. Devflow cannot confirm that the running relay uses this change.');
  });

  it('says nothing of Antigravity, Devin and GLM on enable for a user with none of them', async () => {
    const printed = (['info', 'success', 'warn', 'error', 'message', 'step'] as const)
      .map(level => vi.spyOn(p.log, level).mockImplementation(() => {}));
    spinnerText.mockClear();
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { optIn: 'not_found', signedIn: ['kimi'] });
    expect(process.exitCode).toBe(originalExitCode);
    const text = [...printed.flatMap(spy => spy.mock.calls.flat()), ...spinnerText.mock.calls.flat()].join('\n');
    // The Kimi add shows that the capture sees the provider lines of this run.
    expect(text).toContain('Kimi: saved routing block addition.');
    expect(text).not.toMatch(/Antigravity|Devin|GLM/);
    expect(p.confirm).not.toHaveBeenCalled();
    // The one warning is the picture notice that each user gets.
    expect(printed[2]!.mock.calls.flat()).toEqual([expect.stringContaining('now sends pictures')]);
    expect(JSON.parse(result.routingBytes).providers).toEqual({ kimi: {} });
  });

  it('adds the Antigravity, Devin and GLM blocks on enable when each is proven', async () => {
    const info = vi.spyOn(p.log, 'info').mockImplementation(() => {});
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { optIn: 'found' });
    expect(process.exitCode).toBe(originalExitCode);
    expect(JSON.parse(result.routingBytes).providers).toEqual({ agy: {}, devin: {}, zai: {} });
    for (const label of ['Antigravity', 'Devin', 'GLM']) {
      expect(info.mock.calls.flat()).toContain(`${label}: saved routing block addition.`);
    }
  });

  const offBlocks = { agy: { enabled: false }, devin: { enabled: false } };

  it('refuses to enable with saved provider settings that it cannot read, before any write', async () => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const source = '{"providers":{"devin":{}}}';
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', {
      savedOff: { ids: [], routing: source, content: '{' },
    });
    expect(process.exitCode).toBe(1);
    expect(error).toHaveBeenCalledExactlyOnceWith('Devflow starts no routing while it cannot read the saved provider settings in ' +
      `${path.join(result.machineDir, 'proxy-providers.json')} (cause: invalid). ` +
      'Repair the file: it must be your own regular file with mode 600 and valid JSON. ' +
      'Then run devflow proxy --enable. If you delete the file, you clear each saved off.');
    expect(result.routingBytes).toBe(source);
    expect(result.enabledSaves).toEqual([]);
    expect(result.call).toBeUndefined();
    expect(result.settingsBytes).toBe('{}');
    expect(existsSync(path.join(result.machineDir, 'proxy.json'))).toBe(false);
  });

  it('enables with a linked config that already says off', async () => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', {
      savedOff: { ids: ['agy', 'devin'], linked: JSON.stringify({ providers: offBlocks }) },
    });
    expect(error.mock.calls.flat().join('\n')).not.toContain('still on');
    expect(process.exitCode).toBe(originalExitCode);
    expect(result.enabledSaves).toHaveLength(1);
    expect(JSON.parse(result.routingBytes).providers).toEqual(offBlocks);
  });

  it('writes each saved off before the enabled state is saved and before the relay starts', async () => {
    const info = vi.spyOn(p.log, 'info').mockImplementation(() => {});
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', {
      savedOff: { ids: ['agy', 'devin', 'zai'], routing: '{"providers":{"devin":{"binaryPath":"/opt/d"},"zai":{}}}' },
    });
    expect(process.exitCode).toBe(originalExitCode);
    const expected = { agy: { enabled: false }, devin: { binaryPath: '/opt/d', enabled: false } };
    expect(result.enabledSaves).toHaveLength(1);
    expect(result.enabledSaves[0]?.started).toBe(false);
    expect(JSON.parse(result.enabledSaves[0]?.routing ?? '').providers).toEqual(expected);
    // The relay child recorded the config that it read at its start.
    expect(result.call?.blocks).toEqual(expected);
    const text = info.mock.calls.flat().join('\n');
    expect(text).toContain('Antigravity: saved the route as off in the routing config.');
    expect(text).toContain('Devin: saved the route as off in the routing config.');
    expect(text).toContain('GLM: saved routing block removal.');
    expect(text).not.toMatch(/(Antigravity|Devin): saved routing block removal/);
  });

  it('writes a saved off into the config that this enable creates', async () => {
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { savedOff: { ids: ['agy', 'devin'] } });
    expect(process.exitCode).toBe(originalExitCode);
    expect(result.enabledSaves[0]?.started).toBe(false);
    expect(result.call?.blocks).toEqual(offBlocks);
    expect(JSON.parse(result.routingBytes)).toMatchObject({ port: result.port, providers: offBlocks });
  });

  it('writes a saved off before an adopted relay gets traffic', async () => {
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', {
      adopted: true, savedOff: { ids: ['agy', 'devin'] },
    });
    expect(process.exitCode).toBe(originalExitCode);
    expect(result.enabledSaves[0]?.settings).toBe('{}');
    expect(JSON.parse(result.enabledSaves[0]?.routing ?? '').providers).toEqual(offBlocks);
    expect(result.settingsBytes).toContain('ANTHROPIC_BASE_URL');
  });

  /** Refuse each write of the config that holds an off key. */
  function refuseOffWrite() {
    const write = atomic.writeFileAtomicExclusive;
    vi.spyOn(atomic, 'writeFileAtomicExclusive').mockImplementation(async (file, content, ...rest) => {
      if (file.endsWith('proxy-routing.json') && String(content).includes('"enabled": false')) throw new Error('fixture write failure');
      return write(file, content, ...rest);
    });
  }

  it.each([false, true])('does not start routing if a saved off cannot be written (adopted: %s)', async adopted => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const info = vi.spyOn(p.log, 'info').mockImplementation(() => {});
    refuseOffWrite();
    const source = '{"providers":{"devin":{"binaryPath":"/opt/d"}}}';
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', {
      adopted, savedOff: { ids: ['devin'], routing: source },
    });
    expect(process.exitCode).toBe(1);
    expect(result.call).toBeUndefined();
    expect(result.enabledSaves).toEqual([]);
    expect(result.settingsBytes).toBe('{}');
    expect(await proxyState.readProxyState(result.machineDir)).toMatchObject({ ok: true, value: { enabled: false } });
    expect(error.mock.calls.flat()).toContain('Devin is still on. Devflow could not write the routing config (write-failed).');
    expect(info.mock.calls.flat().join('\n')).not.toContain('saved the route as off');
    expect(JSON.parse(result.routingBytes).providers).toEqual({ devin: { binaryPath: '/opt/d' } });
  });

  it('tries each saved off and reports the completed one when an earlier one fails', async () => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const info = vi.spyOn(p.log, 'info').mockImplementation(() => {});
    // An array is not a provider block, so the Devin off fails. Devin is the first saved off.
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', {
      savedOff: { ids: ['devin', 'agy'], routing: '{"providers":{"devin":[]}}' },
    });
    expect(process.exitCode).toBe(1);
    expect(result.call).toBeUndefined();
    expect(result.enabledSaves).toEqual([]);
    expect(await proxyState.readProxyState(result.machineDir)).toMatchObject({ ok: true, value: { enabled: false } });
    expect(error.mock.calls.flat()).toContain('Devin is still on. Devflow could not write the routing config (invalid-config).');
    expect(info.mock.calls.flat()).toContain('Antigravity: saved the route as off in the routing config.');
    expect(JSON.parse(result.routingBytes).providers).toEqual({ devin: [], agy: { enabled: false } });
  });

  it('leaves routing that was already on as it was if a saved off cannot be written', async () => {
    vi.spyOn(p.log, 'error').mockImplementation(() => {});
    refuseOffWrite();
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', {
      prior: 'managed', savedOff: { ids: ['agy'] },
    });
    expect(process.exitCode).toBe(1);
    expect(result.call).toBeUndefined();
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    expect(await proxyState.readProxyState(result.machineDir)).toMatchObject({ ok: true, value: { enabled: true, port: result.priorPort } });
  });

  it.each(['fresh', 'stale'] as const)('restores a held agent on its saved port with a %s exact cache', { timeout: heldRecoveryTimeoutMs }, async heldCatalog => {
    const { agent, machineDir, pid, port } = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { signedIn: ['codex'], heldCatalog });

    expect(process.exitCode).toBe(originalExitCode);
    expect(await proxyState.readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: true, port } });
    expect(await verifyRelayIdentity(port)).toMatchObject({ ok: true, value: {
      pid: Number(pid.split('\n')[0]), version: doctorJson.PINNED_RELAY_VERSION, relayClass: 'capable',
    } });
    expect(modelDiscovery.discoverExternalModels).toHaveBeenCalledOnce();
    expect(agent).toContain('model: sol\n');
    expect(existsSync(path.join(machineDir, RELAY_HOLD_FILE))).toBe(false);

    const print = vi.fn();
    const log = vi.fn();
    const spawnRefresh = vi.fn(() => { throw new Error('Unexpected provider refresh'); });
    await runSessionStart({ devflowDir: machineDir, print, spawnRefresh, log });
    expect(spawnRefresh).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(print.mock.calls.flat().join('\n')).not.toMatch(/External agents held|Restart external model routing/);
    expect(runHud(path.dirname(machineDir))).not.toContain('held:');
  });

  it('warms only the external catalog on plain enable, not on plain refresh', async () => {
    const { machineDir } = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { adopted: true });
    expect(process.exitCode).toBe(originalExitCode);
    expect(modelDiscovery.discoverExternalModels).toHaveBeenCalledOnce();
    expect(modelDiscovery.discoverClaudeModels).not.toHaveBeenCalled();

    expect(await refreshProviderState(machineDir, {})).toBe('ok');
    expect(modelDiscovery.discoverExternalModels).toHaveBeenCalledOnce();
    expect(modelDiscovery.discoverClaudeModels).not.toHaveBeenCalled();
  });

  it('checks and confirms a retired rule on enable with one discovery per catalog', async () => {
    const { agent, doctorCalls } = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { adopted: true, namedFallback: true });
    expect(process.exitCode).toBe(originalExitCode);
    expect(doctorCalls.trim().split('\n')).toHaveLength(2);
    expect(modelDiscovery.discoverExternalModels).toHaveBeenCalledTimes(1);
    expect(modelDiscovery.discoverClaudeModels).toHaveBeenCalledTimes(1);
    expect(agent).toMatch(/model: devflow-sonnet-4-6-[a-f0-9]{8}\n/);
  });

  it('repairs a revoked Claude model before a cold launch and reapplies the Claude primary', async () => {
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { repair: 'stale' });
    expect(process.exitCode).toBe(originalExitCode);
    expect(result.call).toBeDefined();
    expect(result.routingBytes).not.toContain(staleSource);
    expect(JSON.parse(result.routingBytes).modelRedirects).toBeUndefined();
    expect(result.agent).toContain('model: sonnet\n');
    expect(result.doctorCalls).toBe('["doctor","--json"]\n'.repeat(2));
    expect(await proxyState.readProxyState(result.machineDir)).toMatchObject({ ok: true, value: { enabled: true } });
  });

  it('rejects the cold check if the routing file changes at launch', async () => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const routingAfterStart = '{"providers":{"kimi":{"custom":true}}}\n';
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', {
      repair: 'stale', routingAfterStart, settingsBeforeStart: '{"env":{"MY_VAR":"keep"}}\n',
    });

    expect(error).toHaveBeenCalledWith(expect.stringContaining('The routing config changed during the update. No change was made.'));
    expect(process.exitCode).toBe(1);
    expect(result.doctorCalls).toBe('["doctor","--json"]\n'.repeat(2));
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    expect(result.routingBytes).toBe(routingAfterStart);
  });

  it('does not commit the repair if a same-version relay replaces the listener', async () => {
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { repair: 'mixed', adopted: true, restartAfterCandidateCheck: true });

    expect(result.routingBytes).toBe(result.routingBeforeEnable);
    expect(process.exitCode).toBe(1);
    expect(result.healthReads).toBe(3);
    expect(result.doctorCalls).toBe('["doctor","--json"]\n'.repeat(2));
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
  });

  it('keeps a referenced rule if enable cannot restore the agent primary', async () => {
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { adopted: true, repair: 'stale', mappingBytes: '{' });
    expect(process.exitCode).toBe(1);
    expect(result.doctorCalls).toBe('["doctor","--json"]\n'.repeat(2));
    expect(result.routingBytes).toBe(result.routingBeforeEnable);
    expect(result.agent).toContain(`model: ${staleSource}\n`);
  });

  it('repairs only managed rules and preserves user rules and blocks in order', async () => {
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { repair: 'mixed', adopted: true });
    expect(process.exitCode).toBe(originalExitCode);
    const routing = JSON.parse(result.routingBytes);
    expect(routing.modelRedirects).toStrictEqual(userRules);
    expect(Object.keys(routing.modelRedirects)).toEqual(Object.keys(userRules));
    expect(routing.providers).toStrictEqual(userBlocks);
    expect(Object.keys(routing.providers)).toEqual(Object.keys(userBlocks));
    expect(Object.keys(routing.providers.kimi.custom)).toEqual(['z', 'a']);
    expect(Object.keys(routing.providers.gemini.custom)).toEqual(['y', 'b']);
  });

  it.each([
    ['bad-user', 2, true],
    ['user-only', 1, false],
    ['retry-fails', 2, false],
  ] as const)('fails enable without a routing write for %s', async (repair, checks, reportsUserData) => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { repair, adopted: true });
    expect(process.exitCode).toBe(1);
    expect(result.doctorCalls).toBe('["doctor","--json"]\n'.repeat(checks));
    expect(result.routingBytes).toBe(result.routingBeforeEnable);
    expect(result.settingsBytes).toBe(result.settingsBeforeEnable);
    expect(await proxyState.readProxyState(result.machineDir)).toMatchObject({ ok: true, value: { enabled: false } });
    const lines = error.mock.calls.flat().join('\n').split('\n');
    expect(lines.filter(line => line === userDataError)).toHaveLength(reportsUserData ? 1 : 0);
    expect(lines).toContainEqual(expect.stringContaining('Routing verification failed. See '));
    expect(lines.join('\n')).not.toMatch(/subswitch|sign in/i);
  });

  it('keeps the block a user rule needs with a stored off and warns once', async () => {
    const warn = vi.spyOn(p.log, 'warn').mockImplementation(() => {});
    const { machineDir, call } = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { deferredOff: 'keep-user-block' });
    expect(process.exitCode).toBe(originalExitCode);
    expect(call?.blocks).toEqual({ kimi: { custom: true } });
    const routing = JSON.parse(await fs.readFile(path.join(machineDir, 'proxy-routing.json'), 'utf8'));
    expect(routing.modelRedirects).toStrictEqual({
      opus: { target: 'kimi:kimi-model' },
      'devflow-old': {
        primary: 'anthropic', claudeModel: 'claude-sonnet-4-6', fallbacks: [{ target: 'kimi:kimi-model' }], enabled: false,
      },
    });
    expect(Object.keys(routing.modelRedirects)).toEqual(['opus', 'devflow-old']);
    expect(warn.mock.calls.filter(([line]) => line ===
      'Your routing rule opus uses Kimi. Remove or disable that rule, then run the command again.')).toHaveLength(1);
  });

  it('does not ask for Gemini consent or write an override on enable', async () => {
    const terminal = vi.mocked(p.confirm).mockClear();
    const info = vi.spyOn(p.log, 'info').mockImplementation(() => {});
    const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    try {
      const result = await enableWithRelay(doctorJson.PINNED_RELAY_VERSION, 'success', { adopted: true });
      expect(process.exitCode).toBe(originalExitCode);
      expect(terminal).not.toHaveBeenCalled();
      expect(existsSync(path.join(result.machineDir, 'proxy-providers.json'))).toBe(false);
      expect(info.mock.calls.flat().join('\n')).not.toMatch(/terms|consent/i);
    } finally {
      if (tty === undefined) Reflect.deleteProperty(process.stdin, 'isTTY');
      else Object.defineProperty(process.stdin, 'isTTY', tty);
    }
  });

  it('reports failure when enable cannot reapply the saved mapping', async () => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    await enableWithRelay('0.9.0', 'success', { prior: 'managed', mappingBytes: '{' });
    expect(error).toHaveBeenCalledWith('Cannot reapply the saved agent mapping.');
    expect(process.exitCode).toBe(1);
  });

  it('reports the agent mapping read failure that prevented agent restoration', async () => {
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay('0.9.0', 'detach_fails', { prior: 'managed', mappingBytes: '{' });

    expect(result.agent).toBe(pinnedAgent);
    expect(result.mappingBytes).toBe('{');
    expect(error.mock.calls[0][0]).toContain('Could not complete proxy rollback');
    expect(error.mock.calls[0][0]).toContain('failed to read mapping');
  });

  it('reports the agent write failure that prevented agent restoration', async () => {
    vi.spyOn(linkedFolder, 'writeFileReplacingLink').mockRejectedValueOnce(new Error('agent write failed'));
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    const result = await enableWithRelay('0.9.0', 'detach_fails', { prior: 'managed' });

    expect(result.agent).toBe(pinnedAgent);
    expect(error.mock.calls[0][0]).toContain('Could not complete proxy rollback');
    expect(error.mock.calls[0][0]).toContain('failed to write explore.md — agent write failed');
  });
});

describe('spawnRelayAndWaitForPort', () => {
  // ─── adopted path ────────────────────────────────────────────────────────────

  it('adopted=true — returns ok:true without calling spawnProcess', async () => {
    const spawnProcess = vi.fn();
    const deps = makeSpawnDeps({ spawnProcess });

    const result = await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, true, deps);

    assertOk(result);
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it('adopted=true — spawnedPid is absent (no relay was spawned by us)', async () => {
    const deps = makeSpawnDeps();
    const result = await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, true, deps);
    assertOk(result);
    expect(result.spawnedPid).toBeUndefined();
  });

  // ─── relay-never-accepts path ─────────────────────────────────────────────

  it('relay never accepts (50-iteration timeout) — returns ok:false (rollback trigger)', async () => {
    const deps = makeSpawnDeps({
      isProcessAlive: vi.fn().mockReturnValue(true),   // process always alive
      tcpConnectable: vi.fn().mockResolvedValue(false), // port never opens
    });

    const result = await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, false, deps);

    assertFail(result);
  });

  it('relay never accepts — openLog was called (log written before wait)', async () => {
    const openLog = vi.fn().mockResolvedValue({ fd: 99, close: vi.fn().mockResolvedValue(undefined) });
    const deps = makeSpawnDeps({ openLog, tcpConnectable: vi.fn().mockResolvedValue(false) });

    await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, false, deps);

    expect(openLog).toHaveBeenCalledWith(LOG);
  });

  it('relay never accepts — sleep is called ≤50 times (bounded wait)', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const deps = makeSpawnDeps({ sleep, tcpConnectable: vi.fn().mockResolvedValue(false) });

    await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, false, deps);

    expect(sleep.mock.calls.length).toBeLessThanOrEqual(50);
    expect(sleep.mock.calls.length).toBeGreaterThan(0);
  });

  // ─── process-dies path ───────────────────────────────────────────────────

  it('process dies early (isProcessAlive=false) — returns ok:false when port not up', async () => {
    let callCount = 0;
    const deps = makeSpawnDeps({
      isProcessAlive: vi.fn().mockImplementation(() => {
        callCount++;
        return callCount < 2; // alive on call 1, dead on call 2+
      }),
      tcpConnectable: vi.fn().mockResolvedValue(false), // port not up after death
    });

    const result = await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, false, deps);

    assertFail(result);
  });

  it('process dies and port is up (EADDRINUSE race) — returns ok:true', async () => {
    const deps = makeSpawnDeps({
      isProcessAlive: vi.fn().mockReturnValue(false),
      tcpConnectable: vi.fn().mockResolvedValue(true),
    });

    const result = await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, false, deps);

    assertOk(result);
    expect(result.spawnedPid).toBeUndefined();
  });

  // ─── OS-level error event (REL-1) ────────────────────────────────────────

  it('OS-level spawn error (EMFILE) — returns ok:false without uncaught exception', async () => {
    const deps = makeSpawnDeps({
      spawnProcess: vi.fn().mockImplementation(({ onError }: { onError: (err: Error) => void }) => {
        // Synchronously fire the error event (simulates immediate OS rejection)
        onError(new Error('EMFILE: too many open files'));
        return { pid: 1234 };
      }),
      tcpConnectable: vi.fn().mockResolvedValue(false),
    });

    // Must not throw — the missing error handler (pre-fix) would have caused an uncaught exception
    const result = await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, false, deps);

    assertFail(result);
  });

  it('OS-level spawn error — terminates the wait loop early (sleeps fewer times)', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const deps = makeSpawnDeps({
      spawnProcess: vi.fn().mockImplementation(({ onError }: { onError: (err: Error) => void }) => {
        onError(new Error('ENOMEM'));
        return { pid: undefined };
      }),
      sleep,
      tcpConnectable: vi.fn().mockResolvedValue(false),
    });

    await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, false, deps);

    // With the error set synchronously, the loop should break on the first iteration
    expect(sleep.mock.calls.length).toBeLessThan(50);
  });

  // ─── port-accepts path ───────────────────────────────────────────────────

  it('port accepts on second probe — returns ok:true', async () => {
    let probeCount = 0;
    const deps = makeSpawnDeps({
      isProcessAlive: vi.fn().mockReturnValue(true),
      tcpConnectable: vi.fn().mockImplementation(async () => {
        probeCount++;
        return probeCount >= 2; // accepts on 2nd probe
      }),
    });

    const result = await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, false, deps);

    assertOk(result);
  });

  it('port accepts on first probe — returns ok:true immediately', async () => {
    const deps = makeSpawnDeps({
      isProcessAlive: vi.fn().mockReturnValue(true),
      tcpConnectable: vi.fn().mockResolvedValue(true), // immediately accepts
    });

    const result = await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, false, deps);

    assertOk(result);
  });

  it('self-spawned success — spawnedPid matches pid returned by spawnProcess', async () => {
    const deps = makeSpawnDeps({
      spawnProcess: vi.fn().mockImplementation(() => ({ pid: 9999 })),
      isProcessAlive: vi.fn().mockReturnValue(true),
      tcpConnectable: vi.fn().mockResolvedValue(true),
    });

    const result = await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, false, deps);

    assertOk(result);
    expect(result.spawnedPid).toBe(9999);
  });

  // ─── pid write ───────────────────────────────────────────────────────────

  it('writes pid when process has a pid', async () => {
    const writePid = vi.fn().mockResolvedValue(undefined);
    const deps = makeSpawnDeps({
      writePid,
      spawnProcess: vi.fn().mockImplementation(() => ({ pid: 5678 })),
      tcpConnectable: vi.fn().mockResolvedValue(true), // immediately accepts
    });

    await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, false, deps);

    expect(writePid).toHaveBeenCalledWith(PID_PATH, 5678);
  });

  it('skips pid write when spawnProcess returns no pid', async () => {
    const writePid = vi.fn().mockResolvedValue(undefined);
    const deps = makeSpawnDeps({
      writePid,
      spawnProcess: vi.fn().mockImplementation(() => ({ pid: undefined })),
      tcpConnectable: vi.fn().mockResolvedValue(true),
    });

    await spawnRelayAndWaitForPort(PORT, BIN, CONFIG, LOG, PID_PATH, false, deps);

    expect(writePid).not.toHaveBeenCalled();
  });
});
