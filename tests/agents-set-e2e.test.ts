/**
 * `devflow agents` end to end, in process, against a temp HOME.
 *
 * Drives the real commander command (argument parsing, validation, persistence,
 * reapply, rendering) rather than its pure helpers, so the wiring is covered:
 *   - D-SHIPPED-EFFORT: `--set <agent> --effort inherit|default`
 *   - D-WORKER-AGENTS:  `--set memory`, `--list` and `--reset` with a worker entry
 *
 * HOME and CLAUDE_CONFIG_DIR are pointed at a fresh temp directory before the
 * command module is imported, so nothing here can reach the real ~/.devflow or
 * ~/.claude. Commander keeps parsed option values on the Command instance, so
 * every run imports a fresh module.
 */

import { modelPayload, modelRow } from './fixtures/model-catalog.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { EventEmitter, once } from 'node:events';
import { existsSync } from 'node:fs';
import { getPackageRoot } from '../src/core/paths.js';
import { promises as fs, rmdirSync, unlinkSync } from 'node:fs';
import * as os from 'os';
import * as path from 'path';
import { PINNED_RELAY_VERSION } from '../src/core/doctor-json.js';
import { readAgentMapping } from '../src/core/agent-models.js';
import { PROXY_LOCK_POLL_MS, PROXY_UPDATE_LOCK_NAME } from '../src/core/proxy-update-lock.js';
import { MAX_TTL_MS, modelCacheDir } from '../src/core/cache.js';
import { stripAnsi } from '../src/hud/colors.js';

const { spawn, identify, trustedEntries } = vi.hoisted(() => ({ spawn: vi.fn(), identify: vi.fn(), trustedEntries: vi.fn() }));
vi.mock('../src/core/relay-identity.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/core/relay-identity.js')>(), verifyRelayIdentity: identify,
}));
vi.mock('../src/core/proxy-state.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/core/proxy-state.js')>(), recordTrustedEntries: trustedEntries,
}));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn,
}));

interface RunResult {
  /** Everything the command wrote to stdout, clack log lines included. */
  out: string;
  exitCode: number | string | null | undefined;
}

describe('devflow agents (in process, temp HOME)', () => {
  let home: string;
  let devflowDir: string;
  let mappingFile: string;
  let installDir: string;
  let savedHome: string | undefined;
  let savedClaudeConfig: string | undefined;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-agents-e2e-'));
    devflowDir = path.join(home, '.devflow');
    mappingFile = path.join(devflowDir, 'agent-models.json');
    installDir = path.join(home, '.claude', 'agents', 'devflow');
    await fs.mkdir(devflowDir, { recursive: true });
    await fs.mkdir(installDir, { recursive: true });
    savedHome = process.env.HOME;
    savedClaudeConfig = process.env.CLAUDE_CONFIG_DIR;
    process.env.HOME = home;
    process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
    process.exitCode = undefined;
    spawn.mockReset();
    identify.mockReset().mockResolvedValue({ ok: false, error: 'absent' });
    trustedEntries.mockReset().mockReturnValue({ nodePath: null, cliPath: null });
  });

  afterEach(async () => {
    process.exitCode = undefined;
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    if (savedClaudeConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = savedClaudeConfig;
    vi.restoreAllMocks();
    await fs.rm(home, { recursive: true, force: true });
  });

  async function run(...args: string[]): Promise<RunResult> {
    expect(process.env.HOME, 'the command must never run against the real HOME').toBe(home);
    vi.resetModules();
    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      chunks.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    try {
      const { agentsCommand } = await import('../src/cli/commands/agents.js');
      await agentsCommand.exitOverride().parseAsync(['node', 'agents', ...args]);
    } finally {
      vi.restoreAllMocks();
    }
    const exitCode = process.exitCode;
    process.exitCode = undefined;
    return { out: stripAnsi(chunks.join('')), exitCode };
  }

  const readMapping = async (): Promise<unknown> => JSON.parse(await fs.readFile(mappingFile, 'utf-8'));

  // -------------------------------------------------------------------------
  // D-SHIPPED-EFFORT
  // -------------------------------------------------------------------------

  describe('--effort inherit', () => {
    it('stores "effort": "inherit" under agents.code, and it reads back with no warning', async () => {
      const result = await run('--set', 'code', '--effort', 'inherit');

      expect(result.exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { effort: 'inherit' } } });
      const warnings: string[] = [];
      const read = await readAgentMapping(devflowDir, { onWarning: (m) => warnings.push(m) });
      expect(read.ok && read.value.agents['code']?.effort).toBe('inherit');
      expect(warnings).toEqual([]);
    });

    it('--effort default deletes the key', async () => {
      await run('--set', 'code', '--effort', 'inherit');

      await run('--set', 'code', '--effort', 'default');

      const mapping = await readMapping() as { agents: Record<string, { effort?: string }> };
      expect(mapping.agents['code']?.effort).toBeUndefined();
    });

    it('--set code --effort turbo is rejected and leaves the file unchanged', async () => {
      await run('--set', 'code', '--effort', 'inherit');
      const before = await fs.readFile(mappingFile, 'utf-8');

      const result = await run('--set', 'code', '--effort', 'turbo');

      expect(result.exitCode).toBe(1);
      expect(result.out).toContain('inherit');
      expect(await fs.readFile(mappingFile, 'utf-8')).toBe(before);
    });
  });

  describe('named fallbacks', () => {
    const primary = 'claude-sonnet-5-5';
    const rule = { primary: 'anthropic', claudeModel: primary, fallbacks: [{ target: 'codex:sol' }] };
    const source = `devflow-sonnet-5-5-${createHash('sha256').update(JSON.stringify(rule)).digest('hex').slice(0, 8)}`;
    const routingFile = () => path.join(devflowDir, 'proxy-routing.json');
    const proxyFile = () => path.join(devflowDir, 'proxy.json');
    const saved = { version: 1, agents: { code: { model: 'sonnet', fallback: ['sol'], triggers: ['limit', 'overload'] } } };

    async function enable(): Promise<number> {
      const socket = createServer();
      socket.listen(0, '127.0.0.1');
      const listening = once(socket, 'listening');
      try {
        await listening;
        const address = socket.address();
        if (address === null || typeof address === 'string') throw new Error('Expected a local port');
        expect(address.port).not.toBe(4141);
        await fs.writeFile(proxyFile(), JSON.stringify({ enabled: true, port: address.port }));
        await fs.writeFile(path.join(devflowDir, 'proxy-provider-state.json'), JSON.stringify({
          schema: 1, relayCapable: true, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
          providers: [{ id: 'codex', state: 'signed_in', active: true, expiresAt: null, renewable: false }],
        }), { mode: 0o600 });
        return address.port;
      } finally {
        await new Promise<void>(resolve => socket.close(() => resolve()));
      }
    }

    async function cache() {
      const dir = modelCacheDir(devflowDir);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const put = (name: string, data: unknown) => fs.writeFile(path.join(dir, `${name}-test.json`), JSON.stringify({
        data: JSON.stringify(data), timestamp: Date.now(), ttl: MAX_TTL_MS,
      }));
            await put('external-models-v2', modelPayload([
        modelRow('codex', 'sol', { resolvedId: 'gpt-test' }), modelRow('codex', 'gpt-test', { family: null, picker: false }),
        modelRow('kimi', 'k-test', { resolvedId: 'kimi-test' }), modelRow('gemini', 'gemini-test'),
        modelRow('cursor', 'cursor-test'),
      ]));
      await put('claude-models-v2', {
        kind: 'models', schemaVersion: 3, client: 'claude-code', models: { claude: [primary, 'claude-opus-5-5'] },
      });
    }

    it('saves ordered targets with the shipped primary and prints the three facts', async () => {
      await cache();
      await fs.writeFile(path.join(installDir, 'code.md'), '---\nname: Code\nmodel: sonnet\n---\n');
      const result = await run('--set', 'code', '--fallback', 'sol,k-test');
      expect(result.exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { fallback: ['sol', 'k-test'] } } });
      expect(await fs.readFile(path.join(installDir, 'code.md'), 'utf8')).toMatch(/^model: sonnet$/m);
      expect(result.out).toContain('The fallback provider receives the full request, pictures too.');
      expect(result.out).toContain('Overload and server_error make a fallback more frequent.');
      expect(result.out).toContain('A clear stops the fallback for new sessions.');
      expect(result.out).toContain('The fallback turns on when the proxy is on.');
      expect(result.out).toContain('Kimi: sign-in status unavailable.');
      expect(result.out).not.toMatch(/kimi login|--provider kimi --on/);
      expect(result.out).not.toMatch(/subswitch|restart|paid/i);
      expect(identify).not.toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();
    });

    it.each([['opus', 'sol'], [primary, 'codex:sol']])('stores the Claude primary %s with fallback %s', async (model, fallback) => {
      await cache();
      expect((await run('--set', 'code', '--model', model, '--fallback', fallback)).exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model, fallback: [fallback] } } });
    });

    it.each([
      ['empty list', ['--fallback', ''], 'bare or routed model names'],
      ['empty item', ['--fallback', 'sol,'], 'bare or routed model names'],
      ['four targets', ['--fallback', 'a,b,c,d'], '1 to 3'],
      ['repeated target', ['--fallback', 'sol,sol'], 'only once'],
      ['alias and ID', ['--fallback', 'sol,gpt-test'], 'only once'],
      ['duplicate routed target', ['--fallback', 'sol,codex:sol'], 'only once'],
      ['Cursor', ['--fallback', 'cursor-test'], 'cannot use Cursor as a fallback. Available providers: Codex, Kimi.'],
      ['bare Gemini', ['--fallback', 'gemini-test'], 'Fallback model gemini-test is not available.'],
      ['qualified Gemini', ['--fallback', 'gemini:gemini-test'], 'Gemini is not available.'],
      ['Together', ['--fallback', 'together-test'], 'is not available.'],
      ['clear with triggers', ['--fallback', 'default', '--triggers', 'limit'], 'clear'],
      ['external primary', ['--model', 'gpt-test'], '--fallback default'],
      ['inherited primary', ['--model', 'inherit'], 'Claude model'],
      ['no limit', ['--triggers', 'overload'], 'Set limit'],
      ['repeated trigger', ['--triggers', 'limit,limit'], 'Set limit'],
      ['unknown trigger', ['--triggers', 'limit,other'], 'Set limit'],
    ] as const)('refuses %s without a mapping write', async (_name, args, message) => {
      await cache();
      const bytes = JSON.stringify(saved) + '\n';
      await fs.writeFile(mappingFile, bytes);
      const result = await run('--set', 'code', ...args);
      expect(result.exitCode).toBe(1);
      expect(result.out).toContain(message);
      expect(result.out).not.toMatch(/subswitch|restart|paid/i);
      expect(await fs.readFile(mappingFile, 'utf8')).toBe(bytes);
    });

    it.each([['code', '--triggers'], ['memory', '--triggers'], ['memory', '--fallback']])(
      'refuses %s %s without a mapping', async (agent, option) => {
        const result = await run('--set', agent, option, option === '--fallback' ? 'sol' : 'limit');
        expect(result.exitCode).toBe(1);
        expect(existsSync(mappingFile)).toBe(false);
      },
    );

    it.each(['gemini-test', 'cursor-test', 'together-test'])('saves %s without a provider check on cold catalogs', async target => {
      const result = await run('--set', 'code', '--model', primary, '--fallback', target);
      expect(result.exitCode).toBeUndefined();
      expect(result.out).toContain('Fallback catalog unavailable.');
      expect(result.out).toContain('Claude catalog unavailable.');
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model: primary, fallback: [target] } } });
      expect(spawn).not.toHaveBeenCalled();
    });

    it('keeps a fallback on model default and effort edits, and clears triggers separately', async () => {
      await fs.writeFile(mappingFile, JSON.stringify(saved));
      expect((await run('--set', 'code', '--model', 'default')).exitCode).toBeUndefined();
      expect((await run('--set', 'code', '--effort', 'high')).exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { fallback: ['sol'], triggers: ['limit', 'overload'], effort: 'high' } } });
      expect((await run('--set', 'code', '--triggers', 'default')).exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { fallback: ['sol'], effort: 'high' } } });
    });

    it('removes triggers even if the saved primary is no longer in the cache', async () => {
      await cache();
      await fs.writeFile(mappingFile, JSON.stringify({ ...saved, agents: { code: { ...saved.agents.code, model: 'claude-old-test' } } }));
      expect((await run('--set', 'code', '--triggers', 'default')).exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model: 'claude-old-test', fallback: ['sol'] } } });
    });

    it('stores explicit triggers and leaves the default trigger field absent', async () => {
      await cache();
      expect((await run('--set', 'code', '--fallback', 'sol', '--triggers', 'overload,limit')).exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { fallback: ['sol'], triggers: ['limit', 'overload'] } } });
      expect((await run('--set', 'code', '--triggers', 'default')).exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { fallback: ['sol'] } } });
    });

    it('clears a fallback and triggers in the same edit as an external primary', async () => {
      await cache();
      await fs.writeFile(mappingFile, JSON.stringify(saved));
      expect((await run('--set', 'code', '--model', 'gpt-test', '--fallback', 'default')).exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model: 'gpt-test', provider: 'codex' } } });
    });

    it('reports the count and refuses a seventeenth rule before any write', async () => {
      await cache();
      const routing = JSON.stringify({ modelRedirects: Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`user-${i}`, {}])) });
      const before = JSON.stringify({ version: 1, agents: { code: { model: 'sonnet', fallback: ['sol'] } } });
      await fs.writeFile(mappingFile, before);
      await fs.writeFile(routingFile(), routing, { mode: 0o600 });
      expect((await run('--set', 'review', '--model', primary, '--fallback', 'sol')).exitCode).toBeUndefined();
      const shared = await fs.readFile(mappingFile, 'utf8');
      const rejected = await run('--set', 'review', '--model', 'opus');
      expect(rejected.exitCode).toBe(1);
      expect(rejected.out).toMatch(/17.*16/);
      expect(await fs.readFile(mappingFile, 'utf8')).toBe(shared);
      expect(await fs.readFile(routingFile(), 'utf8')).toBe(routing);
    });

    it('refuses a changed fallback when the limit check cannot read the routing rules', async () => {
      await enable();
      await cache();
      const before = JSON.stringify(saved) + '\n';
      await fs.writeFile(mappingFile, before);
      await fs.writeFile(routingFile(), '{', { mode: 0o600 });
      trustedEntries.mockReturnValue({ nodePath: process.execPath, cliPath: path.join(getPackageRoot(), 'dist', 'cli.js') });

      const result = await run('--set', 'code', '--fallback', 'k-test');

      expect(result.exitCode).toBe(1);
      expect(result.out).toContain('Cannot read the routing rules to check the fallback limit.');
      expect(await fs.readFile(mappingFile, 'utf8')).toBe(before);
      expect(trustedEntries).not.toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();
    });

    it('lists file and cache states and checks relay identity only with the proxy on', async () => {
      await cache();
      const noFallback = (await run('--list')).out;
      expect(noFallback).not.toContain('Fallbacks');
      await fs.writeFile(mappingFile, JSON.stringify({ version: 1, agents: { code: { model: 'sonnet', fallback: ['sol'] } } }));
      expect((await run('--list')).out).toContain('sol — proxy off');
      expect(identify).not.toHaveBeenCalled();
      await enable();
      expect((await run('--list')).out).toContain('sol — saved');
      await fs.writeFile(routingFile(), JSON.stringify({ modelRedirects: { [source]: rule } }), { mode: 0o600 });
      expect((await run('--list')).out).toContain('sol — configured');
      await fs.writeFile(routingFile(), JSON.stringify({ modelRedirects: { [source]: { ...rule, enabled: false } } }));
      expect((await run('--list')).out).toContain('sol — retired');
      await fs.writeFile(mappingFile, JSON.stringify({ ...saved, agents: { code: { fallback: ['gemini-test'], triggers: ['limit', 'overload'] } } }));
      expect((await run('--list')).out).toContain('gemini-test (triggers: limit,overload) — dropped:');
      expect(identify).toHaveBeenCalledTimes(4);
      expect(spawn).not.toHaveBeenCalled();
    });

    it('reapplies only the matching live rule and leaves the routing file intact on clear', async () => {
      const port = await enable();
      await cache();
      const routing = JSON.stringify({ modelRedirects: { [source]: rule, opus: { target: 'user-route' } } });
      await fs.writeFile(routingFile(), routing, { mode: 0o600 });
      const agentFile = path.join(installDir, 'code.md');
      await fs.writeFile(agentFile, '---\nname: Code\nmodel: sonnet\n---\n');
      identify.mockResolvedValue({ ok: true, value: { relayClass: 'capable', version: '0.14.0', pid: 1, nonce: 'a'.repeat(32), health: {
        modelRedirects: [{ source, claudeModel: primary, kind: 'primary', enabled: true }],
      } } });
      expect((await run('--set', 'code', '--model', 'sonnet', '--fallback', 'sol')).exitCode).toBeUndefined();
      expect(identify).toHaveBeenCalledTimes(1);
      expect(identify.mock.calls[0]?.[0]).toBe(port);
      expect(await fs.readFile(agentFile, 'utf8')).toContain(`model: ${source}\n`);
      expect((await run('--set', 'code', '--fallback', 'default')).exitCode).toBeUndefined();
      expect(await fs.readFile(agentFile, 'utf8')).toMatch(/^model: sonnet$/m);
      expect(await fs.readFile(routingFile(), 'utf8')).toBe(routing);
    });

    it('keeps the Claude primary if the routing file changes during the save health check', async () => {
      await enable();
      await cache();
      await fs.writeFile(routingFile(), JSON.stringify({ modelRedirects: { [source]: rule } }), { mode: 0o600 });
      const agentFile = path.join(installDir, 'code.md');
      await fs.writeFile(agentFile, '---\nname: Code\nmodel: sonnet\n---\n');
      identify.mockImplementationOnce(async () => {
        await fs.writeFile(routingFile(), '{}');
        return { ok: true, value: { relayClass: 'capable', version: '0.14.0', pid: 1, nonce: 'a'.repeat(32), health: {
          modelRedirects: [{ source, claudeModel: primary, kind: 'primary', enabled: true }],
        } } };
      });
      expect((await run('--set', 'code', '--fallback', 'sol')).exitCode).toBeUndefined();
      expect(identify).toHaveBeenCalledOnce();
      expect(await fs.readFile(agentFile, 'utf8')).toMatch(/^model: sonnet$/m);
    });

    it.each(['unavailable', 'no nonce', 'no matching live rule', 'routing changed', 'confirmed'] as const)(
      'rechecks a named fallback on an unrelated save (%s)', async health => {
        await enable();
        await cache();
        const routing = JSON.stringify({ modelRedirects: { [source]: rule } });
        await fs.writeFile(routingFile(), routing, { mode: 0o600 });
        const agentFile = path.join(installDir, 'code.md');
        await fs.writeFile(agentFile, `---\nname: Code\nmodel: ${source}\n---\n`);
        const mapping = { version: 1, agents: { code: { model: 'sonnet', fallback: ['sol'] } } };
        await fs.writeFile(mappingFile, JSON.stringify(mapping));
        const cli = path.join(getPackageRoot(), 'dist', 'cli.js');
        trustedEntries.mockReturnValue({ nodePath: process.execPath, cliPath: cli });
        const lockPresent: boolean[] = [];
        spawn.mockImplementation(() => {
          lockPresent.push(existsSync(path.join(devflowDir, PROXY_UPDATE_LOCK_NAME)));
          return Object.assign(new EventEmitter(), { unref: vi.fn() });
        });
        identify.mockImplementationOnce(async () => {
          if (health === 'unavailable') return { ok: false, error: 'absent' };
          if (health === 'routing changed') await fs.writeFile(routingFile(), '{}');
          return { ok: true, value: { relayClass: 'capable', version: '0.14.0', pid: 1, nonce: health === 'no nonce' ? undefined : 'a'.repeat(32), health: {
            modelRedirects: health === 'no matching live rule' ? [] : [{ source, claudeModel: primary, kind: 'primary', enabled: true }],
          } } };
        });

        const result = await run('--set', 'code', '--effort', 'high');

        const kept = health === 'confirmed' || health === 'unavailable' || health === 'no nonce';
        expect(result.exitCode).toBeUndefined();
        expect(identify).toHaveBeenCalledOnce();
        expect(await readMapping()).toEqual({ version: 1, agents: { code: { ...mapping.agents.code, effort: 'high' } } });
        expect(await fs.readFile(agentFile, 'utf8')).toContain(`model: ${kept ? source : 'sonnet'}\n`);
        expect(await fs.readFile(routingFile(), 'utf8')).toBe(health === 'routing changed' ? '{}' : routing);
        // Only a committed rule without a matching live rule needs a refresh here.
        expect(lockPresent).toEqual(health === 'no matching live rule' ? [false] : []);
      },
    );

    it('saves a fallback without a refresh claim if the CLI path is not trusted', async () => {
      await enable();
      await cache();
      trustedEntries.mockReturnValue({ nodePath: process.execPath, cliPath: null });

      const result = await run('--set', 'code', '--model', 'sonnet', '--fallback', 'sol');

      expect(result.exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model: 'sonnet', fallback: ['sol'] } } });
      expect(trustedEntries).toHaveBeenCalledOnce();
      expect(spawn).not.toHaveBeenCalled();
      expect(result.out).not.toMatch(/background|refresh/i);
    });

    it('launches one unthrottled refresh after set and reset, not after a no-op or effort edit', async () => {
      await enable();
      await fs.writeFile(path.join(devflowDir, 'proxy-provider-state.json'), JSON.stringify({
        schema: 1, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null, providers: [],
      }), { mode: 0o600 });
      const cli = path.join(getPackageRoot(), 'dist', 'cli.js');
      trustedEntries.mockReturnValue({ nodePath: process.execPath, cliPath: cli });
      const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
      spawn.mockImplementation(() => {
        expect(existsSync(path.join(devflowDir, PROXY_UPDATE_LOCK_NAME))).toBe(false);
        return child;
      });
      const result = await run('--set', 'code', '--fallback', 'sol');
      expect(result.exitCode).toBeUndefined();
      expect(result.out).toContain('Saved. Devflow requested a background refresh. Check with `devflow agents --list`.');
      expect((await run('--set', 'code', '--fallback', 'sol')).exitCode).toBeUndefined();
      expect((await run('--set', 'code', '--effort', 'high')).exitCode).toBeUndefined();
      expect(spawn).toHaveBeenCalledTimes(1);
      const [exe, args, opts] = spawn.mock.calls[0] ?? [];
      expect(exe).toBe(process.execPath);
      expect(args).toEqual([cli, 'proxy', '--refresh-state', '--background-refresh', '--claude-config-dir', path.join(home, '.claude')]);
      expect(opts).toMatchObject({ cwd: devflowDir, stdio: 'ignore', detached: true, env: { HOME: home } });
      expect(opts.env).not.toHaveProperty('NODE_OPTIONS');
      child.emit('error', new Error('inert test child'));
      const routing = '{"modelRedirects":{"opus":{"target":"user-route"}}}\n';
      await fs.writeFile(routingFile(), routing, { mode: 0o600 });
      expect((await run('--reset', '--yes')).exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: {} });
      expect(await fs.readFile(routingFile(), 'utf8')).toBe(routing);
      expect(spawn).toHaveBeenCalledTimes(2);
      expect(child.unref).toHaveBeenCalledTimes(2);
    });
  });

  describe('--set external models', () => {
    const savedMapping = '{"version":1,"agents":{"code":{"model":"sonnet"}}}\n';
    const routingFile = (): string => path.join(devflowDir, 'proxy-routing.json');

    async function seedCatalog(cursor: readonly string[] = ['paid-test', 'free-test'], age = 0): Promise<void> {
      const cacheDir = modelCacheDir(devflowDir);
      await fs.mkdir(cacheDir, { recursive: true, mode: 0o700 });
      const data = JSON.stringify(modelPayload([
        modelRow('codex', 'gpt-test'), modelRow('kimi', 'k-test', { resolvedId: 'kimi-test' }), modelRow('gemini', 'gemini-test'),
        ...cursor.map(id => modelRow('cursor', id, { bareName: null, modelLine: `cursor:${id}`, billing: id === 'free-test' ? 'included' : 'paid-only' })),
      ]));
      await fs.writeFile(path.join(cacheDir, 'external-models-v2-test.json'), JSON.stringify({
        data, timestamp: Date.now() - age, ttl: MAX_TTL_MS,
      }));
    }

    it.each([
      ['with fresh paid billing', ['paid-test'], 0, 'paid-test', true],
      ['with fresh included billing', ['free-test'], 0, 'free-test', false],
      ['with stale paid billing', ['paid-test'], MAX_TTL_MS + 1, 'paid-test', false],
    ] as const)('saves a Cursor selection %s with the correct billing mark', async (_label, rows, age, id, marked) => {
      await seedCatalog(rows, age);
      const routing = '{"providers":{"cursor":{"allowPaidModels":false}}}\n';
      await fs.writeFile(routingFile(), routing);
      const model = `cursor:${id}`;
      const result = await run('--set', 'code', '--model', model);

      expect(result.exitCode).toBeUndefined();
      expect(result.out.split('This Cursor model can incur charges.')).toHaveLength(marked ? 2 : 1);
      expect(result.out.split('allowPaidModels: true')).toHaveLength(marked ? 2 : 1);
      expect(result.out).not.toMatch(/--allow-paid|subswitch/i);
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model, provider: 'cursor' } } });
      expect(await fs.readFile(routingFile(), 'utf-8')).toBe(routing);
    });

    it.each([
      ['agy', 'agy:hydrogen', 'installed'],
      ['zai', 'zai:glm', 'signed_in'],
    ])('asks for no sign-in command when %s has none', async (id, model, state) => {
      const dir = modelCacheDir(devflowDir);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const data = JSON.stringify(modelPayload([modelRow(id, model.slice(id.length + 1), { bareName: null, modelLine: model })]));
      await fs.writeFile(path.join(dir, `external-models-v2-${PINNED_RELAY_VERSION}.json`), JSON.stringify({ data, timestamp: Date.now(), ttl: MAX_TTL_MS }));
      await fs.writeFile(path.join(devflowDir, 'proxy.json'), '{"enabled":false}');
      await fs.writeFile(routingFile(), JSON.stringify({ providers: { [id]: {} } }), { mode: 0o600 });
      await fs.writeFile(path.join(devflowDir, 'proxy-provider-state.json'), JSON.stringify({
        schema: 1, relayCapable: true, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
        providers: [{ id, state, active: false, expiresAt: null, renewable: false }],
      }), { mode: 0o600 });

      const result = await run('--set', 'code', '--model', model);

      expect(result.exitCode, result.out).toBeUndefined();
      expect(result.out).toContain('inactive until you run devflow proxy --enable');
      expect(result.out).not.toMatch(/run null|sign-in is required/);
    });

    async function seedDevin(configured: boolean, state: 'signed_in' | null): Promise<void> {
      const dir = modelCacheDir(devflowDir);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const data = JSON.stringify(modelPayload([modelRow('devin', 'opus', { bareName: null, modelLine: 'devin:opus' })]));
      await fs.writeFile(path.join(dir, `external-models-v2-${PINNED_RELAY_VERSION}.json`), JSON.stringify({ data, timestamp: Date.now(), ttl: MAX_TTL_MS }));
      await fs.writeFile(path.join(devflowDir, 'proxy.json'), '{"enabled":false}');
      await fs.writeFile(routingFile(), JSON.stringify({ providers: configured ? { devin: {} } : {} }), { mode: 0o600 });
      if (state === null) return;
      await fs.writeFile(path.join(devflowDir, 'proxy-provider-state.json'), JSON.stringify({
        schema: 1, relayCapable: true, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
        providers: [{ id: 'devin', state, active: false, expiresAt: null, renewable: false }],
      }), { mode: 0o600 });
    }

    it.each([
      ['the qualified name', ['--model', 'devin:opus']],
      ['the provider and the model', ['--provider', 'devin', '--model', 'opus']],
    ])('saves a proven Devin model from %s, with no sign-in warning', async (_name, args) => {
      await seedDevin(true, 'signed_in');

      const result = await run('--set', 'code', ...args);

      expect(result.exitCode, result.out).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model: 'devin:opus', provider: 'devin' } } });
      expect(result.out).not.toMatch(/sign-in is required|devin auth login/);
    });

    it('names the Devin line, not a missing block, when the command names Devin without proof', async () => {
      await seedDevin(false, null);

      const result = await run('--set', 'code', '--model', 'devin:opus');

      expect(result.exitCode, result.out).toBeUndefined();
      expect(result.out).toContain('Devin: sign-in status unavailable.');
      expect(result.out).not.toContain('has no routing block');
    });

    it('shows the paid note for an exact routable Cursor line outside the picker', async () => {
      const dir = modelCacheDir(devflowDir);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const data = JSON.stringify(modelPayload([modelRow('cursor', 'custom', { picker: false, billing: undefined })]));
      await fs.writeFile(path.join(dir, `external-models-v2-${PINNED_RELAY_VERSION}.json`), JSON.stringify({ data, timestamp: Date.now(), ttl: MAX_TTL_MS }));
      const result = await run('--set', 'code', '--model', 'custom');
      expect(result.exitCode, result.out).toBeUndefined();
      expect(result.out).toContain('allowPaidModels: true');
      expect(await readMapping()).toMatchObject({ agents: { code: { model: 'custom', provider: 'cursor' } } });
    });

    it('restores the shipped model for an unproved Codex pair without a catalog', async () => {
      const agent = path.join(installDir, 'code.md');
      await fs.writeFile(agent, '---\nname: Code\nmodel: gpt-test\nprovider: codex\n---\n');
      await fs.writeFile(mappingFile, JSON.stringify({ version: 1, agents: { code: { model: 'gpt-test', provider: 'codex' } } }));
      const result = await run('--set', 'code', '--model', 'default');
      expect(result.exitCode, result.out).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: {} } });
      const content = await fs.readFile(agent, 'utf8');
      expect(content).toMatch(/\nmodel: (?:claude-)?sonnet/);
      expect(content).not.toContain('provider:');
      expect(spawn).not.toHaveBeenCalled();
    });

    it('rejects an external model and accepts Claude without a cold discovery spawn', async () => {
      await fs.writeFile(path.join(devflowDir, 'proxy.json'), '{"enabled":true,"port":45453}');
      const rejected = await run('--set', 'code', '--model', 'grok');
      expect(rejected.exitCode).toBe(1);
      expect(rejected.out).toContain('open `devflow agents`');
      await expect(fs.access(mappingFile)).rejects.toMatchObject({ code: 'ENOENT' });

      expect((await run('--set', 'code', '--model', 'opus')).exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model: 'opus' } } });
      expect(spawn).not.toHaveBeenCalled();
    });

    describe('while a relay runs', () => {
      beforeEach(async () => {
        await fs.writeFile(path.join(devflowDir, 'proxy.json'), '{"enabled":true,"port":45453}');
        identify.mockResolvedValue({ ok: true, value: { relayClass: 'capable', version: PINNED_RELAY_VERSION, nonce: 'a'.repeat(32) } });
      });

      /** The catalog command of the relay package prints `stdout` and exits. */
      const answerCatalog = (stdout: string, code = 0) => spawn.mockImplementation(() => {
        const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: vi.fn(), unref: vi.fn() });
        setImmediate(() => {
          child.stdout.emit('data', Buffer.from(stdout));
          child.emit('close', code);
        });
        return child;
      });
      const models = JSON.stringify(modelPayload([modelRow('codex', 'astra')]));

      it.each([
        ['an empty model list:', undefined],
        ['a model list of an older relay without the model:', '0.0.1'],
      ])('%s reads the current list once and saves the model', async (_label, cached) => {
        if (cached !== undefined) {
          const dir = modelCacheDir(devflowDir);
          await fs.mkdir(dir, { recursive: true, mode: 0o700 });
          await fs.writeFile(path.join(dir, `external-models-v2-${cached}.json`), JSON.stringify({
            data: JSON.stringify(modelPayload([modelRow('codex', 'sol')])), timestamp: Date.now(), ttl: MAX_TTL_MS,
          }));
        }
        answerCatalog(models);
        for (const agent of ['code', 'review']) {
          const result = await run('--set', agent, '--provider', 'codex', '--model', 'astra');
          expect(result.exitCode, result.out).toBeUndefined();
        }
        const pair = { model: 'astra', provider: 'codex' };
        expect(await readMapping()).toEqual({ version: 1, agents: { code: pair, review: pair } });
        expect(spawn).toHaveBeenCalledOnce();
      });

      it('keeps the refusal when the list cannot be read', async () => {
        answerCatalog('', 1);
        const result = await run('--set', 'code', '--provider', 'codex', '--model', 'astra');
        expect(result.exitCode).toBe(1);
        expect(result.out).toContain('To fill the model list');
        await expect(fs.access(mappingFile)).rejects.toMatchObject({ code: 'ENOENT' });
      });

      it.each([['--model', 'opus'], ['--model', 'default'], ['--effort', 'high'], ['--fallback', 'default']])(
        'starts no process for %s %s', async (...args) => {
          await run('--set', 'code', ...args);
          await run('--set', 'memory', '--model', 'gpt-5');
          expect(spawn).not.toHaveBeenCalled();
        });
    });

    it.each(['linked entry', 'excess entries'])('refuses an external selection from a cache with %s', async scenario => {
      await seedCatalog(['outside']);
      const cache = modelCacheDir(devflowDir);
      if (scenario === 'linked entry') {
        const entry = path.join(cache, 'external-models-v2-test.json');
        const target = path.join(home, 'saved-catalog.json');
        await fs.rename(entry, target);
        await fs.symlink(target, entry);
      } else {
        await Promise.all(Array.from({ length: 128 }, (_, i) => fs.writeFile(path.join(cache, `other-${i}`), '')));
      }
      const result = await run('--set', 'code', '--model', 'cursor:outside');
      expect(result.exitCode).toBe(1);
      expect(result.out).toContain('open `devflow agents`');
      expect(spawn).not.toHaveBeenCalled();
      await expect(fs.access(mappingFile)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('gives the same dormant save with and without the hidden flag', async () => {
      await seedCatalog();
      const agentPath = path.join(installDir, 'code.md');
      const content = '---\nname: Code\nmodel: sonnet\n---\n';
      await fs.writeFile(agentPath, content);
      const args = ['--set', 'code', '--model', 'cursor:paid-test'];
      const first = await run(...args);
      const saved = await fs.readFile(mappingFile, 'utf-8');
      await fs.writeFile(agentPath, content);

      expect(first.exitCode).toBeUndefined();
      expect(await run(...args, '--allow-paid')).toEqual(first);
      expect(await fs.readFile(mappingFile, 'utf-8')).toBe(saved);
      expect(await fs.readFile(agentPath, 'utf-8')).toMatch(/^model: sonnet$/m);
      await expect(fs.access(routingFile())).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it.each([
      ['{"version":1,"providers":{"kimi":"off"}}', 'Kimi is turned off. To turn it on, run devflow proxy --provider kimi --on.'],
      ['{}', 'Kimi provider settings are unreadable.'],
      [null, 'Kimi: sign-in status unavailable.'],
    ])('reports why Kimi is not usable (override: %s)', async (override, expected) => {
      await seedCatalog();
      await fs.writeFile(path.join(devflowDir, 'proxy.json'), '{"enabled":true}\n');
      if (override !== null) {
        await fs.writeFile(routingFile(), '{"providers":{"kimi":{}}}\n');
        await fs.writeFile(path.join(devflowDir, 'proxy-providers.json'), override, { mode: 0o600 });
      }

      const result = await run('--set', 'code', '--model', 'k-test');

      expect(result.exitCode).toBeUndefined();
      expect(result.out).toContain(expected);
      expect(await readMapping()).toMatchObject({ agents: { code: { model: 'k-test' } } });
    });

    it.each(['signed_out', 'expired'] as const)('saves a %s model without discovery and keeps the installed default', async state => {
      await seedCatalog();
      await fs.writeFile(path.join(devflowDir, 'proxy.json'), '{"enabled":true}\n');
      const routing = '{"providers":{"kimi":{}},"authFallbacks":{"k-test":"sonnet"}}\n';
      await fs.writeFile(routingFile(), routing);
      const agent = path.join(installDir, 'code.md');
      await fs.writeFile(agent, '---\nname: Code\nmodel: sonnet\n---\n');
      await fs.writeFile(path.join(devflowDir, 'proxy-provider-state.json'), JSON.stringify({
        schema: 1, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
        providers: [{ id: 'kimi', state, active: true, expiresAt: null, renewable: false }],
      }), { mode: 0o600 });
      spawn.mockClear();

      const result = await run('--set', 'code', '--model', 'k-test');

      expect(result.exitCode).toBeUndefined();
      expect(result.out).toContain('Kimi: To sign in, run kimi login.');
      expect(result.out).toContain('kimi login');
      expect(spawn).not.toHaveBeenCalled();
      expect(await readMapping()).toMatchObject({ agents: { code: { model: 'k-test' } } });
      expect(await fs.readFile(agent, 'utf-8')).toMatch(/^model: sonnet$/m);
      identify.mockResolvedValueOnce({ ok: true, value: { relayClass: 'capable', version: PINNED_RELAY_VERSION, nonce: 'a'.repeat(32) } });
      const list = await run('--list');
      const signIn = state === 'expired' ? 'sign-in expired' : 'signed out';
      expect(list.out).toMatch(new RegExp(`^code\\s+sonnet\\s+Kimi\\s+k-test \\(${signIn}\\)\\s+.*saved-inactive$`, 'm'));
      expect((await run('--reset', '--yes')).exitCode).toBeUndefined();
      expect(spawn).not.toHaveBeenCalled();
      expect(await fs.readFile(routingFile(), 'utf-8')).toBe(routing);
    });

    it('saves a free Cursor id and reads the routing config once without changing it', async () => {
      await seedCatalog();
      const routing = '{ "providers": { "cursor": {} } }\n';
      await fs.writeFile(routingFile(), routing);
      const open = vi.spyOn(fs, 'open');

      const result = await run('--set', 'code', '--model', 'cursor:free-test');

      expect(result.exitCode).toBeUndefined();
      expect(result.out).toContain('External model saved');
      expect(result.out).toContain('Cursor: sign-in status unavailable.');
      expect(result.out).not.toContain('Cursor is not turned on');
      expect(result.out).not.toContain('allowPaidModels');
      expect(open.mock.calls.filter(([filePath]) => filePath === routingFile())).toHaveLength(1);
      expect(await fs.readFile(routingFile(), 'utf-8')).toBe(routing);
    });

    it.each([
      ['k-test', 'Kimi', 'k-test'],
      ['codex:gpt-test', 'Codex', 'gpt-test'],
      ['kimi:k-test', 'Kimi', 'k-test'],
      ['cursor:free-test', 'Cursor', 'cursor:free-test'],
    ])('saves %s before provider setup and prints the sign-in status', async (input, label, model) => {
      await seedCatalog();

      const result = await run('--set', 'code', '--model', input);

      expect(result.exitCode).toBeUndefined();
      expect(result.out).toContain(`${label}: sign-in status unavailable.`);
      expect(result.out).not.toMatch(/proxy-routing\.json|proxy --disable, then|allowPaidModels/);
      expect(result.out).not.toMatch(/subswitch/i);
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model, provider: label.toLowerCase() } } });
    });

    it.each([
      ['gemini-test', []], ['gemini:gemini-test', []], ['gemini-test', ['--provider', 'gemini']],
    ] as const)('refuses a new Gemini selection %s with flags %j without a write', async (model, flags) => {
      await seedCatalog();
      await fs.writeFile(mappingFile, savedMapping);
      const routing = '{ "providers": { "gemini" : {} } }\n';
      await fs.writeFile(routingFile(), routing);
      const agent = path.join(installDir, 'code.md');
      const content = '---\nname: Code\nmodel: sonnet\n---\n';
      await fs.writeFile(agent, content);

      const result = await run('--set', 'code', '--model', model, ...flags);

      expect(result.exitCode).toBe(1);
      expect(result.out).toContain('Valid providers: claude, codex, kimi, cursor, agy, devin, zai.');
      expect(result.out).not.toMatch(/sign.in/i);
      expect(await fs.readFile(mappingFile, 'utf8')).toBe(savedMapping);
      expect(await fs.readFile(routingFile(), 'utf8')).toBe(routing);
      expect(await fs.readFile(agent, 'utf8')).toBe(content);
      expect(spawn).not.toHaveBeenCalled();
    });

    it.each([
      ['cursor', 'opus', 'cursor:opus', 'cursor'],
      ['cursor', 'grok', 'grok', 'cursor'],
      ['codex', 'sol', 'sol', 'codex'],
      ['cursor', 'carbon', 'cursor:carbon', 'cursor'],
      ['codex', 'codex:astra', 'astra', 'codex'],
      [null, 'carbon', 'carbon', 'kimi'],
      [null, 'cursor:carbon', 'cursor:carbon', 'cursor'],
    ] as const)('writes provider %s and input %s as a pair in both stores', async (provider, input, model, owner) => {
      const catalogDir = modelCacheDir(devflowDir);
      await fs.mkdir(catalogDir, { recursive: true, mode: 0o700 });
      const data = JSON.stringify(modelPayload([
        modelRow('cursor', 'opus', { bareName: null, modelLine: 'cursor:opus', resolvedId: 'claude-opus-test' }),
        modelRow('cursor', 'carbon', { bareName: null, modelLine: 'cursor:carbon', resolvedId: 'kimi-carbon' }),
        modelRow('kimi', 'carbon', { resolvedId: 'kimi-carbon' }), modelRow('codex', 'astra'),
        modelRow('cursor', 'grok'), modelRow('codex', 'sol'),
      ]));
      await fs.writeFile(path.join(catalogDir, `external-models-v2-${PINNED_RELAY_VERSION}.json`), JSON.stringify({ data, timestamp: Date.now(), ttl: MAX_TTL_MS }));
      await fs.writeFile(path.join(devflowDir, 'proxy.json'), '{"enabled":true,"port":45453}');
      await fs.writeFile(routingFile(), '{"providers":{"cursor":{},"kimi":{}}}', { mode: 0o600 });
      await fs.writeFile(path.join(devflowDir, 'proxy-provider-state.json'), JSON.stringify({
        schema: 1, relayCapable: true, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
        providers: [{ id: owner, state: 'signed_in', active: true, expiresAt: null, renewable: false }],
      }), { mode: 0o600 });
      identify.mockResolvedValue({ ok: true, value: { relayClass: 'capable', version: PINNED_RELAY_VERSION, nonce: 'a'.repeat(32) } });
      const agent = path.join(installDir, 'code.md');
      await fs.writeFile(agent, '---\nname: Code\nmodel: sonnet\n---\n');
      const result = await run('--set', 'code', '--model', input, ...(provider === null ? [] : ['--provider', provider]));
      expect(result.exitCode, result.out).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model, provider: owner } } });
      expect(await fs.readFile(agent, 'utf-8')).toContain(`model: ${model}\nprovider: ${owner}\n`);
    });

    it('keeps an effort that the selected family does not accept and warns', async () => {
      await seedCatalog();
      const result = await run('--set', 'code', '--provider', 'kimi', '--model', 'k-test', '--effort', 'high');
      expect(result.exitCode).toBeUndefined();
      expect(result.out).toContain('k-test does not accept effort high. The relay uses its default.');
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model: 'k-test', provider: 'kimi', effort: 'high' } } });
    });

    it.each([{ model: 'cursor:opus', provider: 'codex' }, { provider: 'cursor' }])(
      'keeps a mismatch %j on an effort edit and clears it on a reset to default', async row => {
        await fs.writeFile(mappingFile, JSON.stringify({ version: 1, agents: { code: row } }));
        expect((await run('--set', 'code', '--effort', 'low')).exitCode).toBeUndefined();
        expect(await readMapping()).toEqual({ version: 1, agents: { code: { ...row, effort: 'low' } } });
        expect((await run('--set', 'code', '--model', 'default')).exitCode).toBeUndefined();
        expect(await readMapping()).toEqual({ version: 1, agents: { code: { effort: 'low' } } });
      },
    );

    it('checks the normalized Cursor Opus line before the fallback primary', async () => {
      await seedCatalog(['opus']);
      const before = '{"version":1,"agents":{"code":{"model":"sonnet","fallback":["gpt-test"]}}}\n';
      await fs.writeFile(mappingFile, before);
      const result = await run('--set', 'code', '--provider', 'cursor', '--model', 'opus');
      expect(result.exitCode).toBe(1);
      expect(result.out).toContain('clear the fallback');
      expect(await fs.readFile(mappingFile, 'utf-8')).toBe(before);
    });

    it.each([
      ['together:test', 'Unknown model provider'],
      ['other:test', 'Unknown model provider'],
      ['cursor:two:parts', 'Invalid qualified model id'],
    ])('rejects %s and keeps the mapping bytes', async (model, hint) => {
      await fs.writeFile(mappingFile, savedMapping);

      const result = await run('--set', 'code', '--model', model);

      expect(result.exitCode).toBe(1);
      expect(result.out).toContain(hint);
      expect(await fs.readFile(mappingFile, 'utf-8')).toBe(savedMapping);
    });
  });

  it('keeps both concurrent edits to different agents', async () => {
    const first = (await import('../src/cli/commands/agents.js')).agentsCommand;
    vi.resetModules();
    const second = (await import('../src/cli/commands/agents.js')).agentsCommand;
    await Promise.all([
      first.parseAsync(['--set', 'code', '--model', 'opus'], { from: 'user' }),
      second.parseAsync(['--set', 'review', '--effort', 'low'], { from: 'user' }),
    ]);

    expect(process.exitCode).toBeUndefined();
    expect(await readMapping()).toEqual({ version: 1, agents: { code: { model: 'opus' }, review: { effort: 'low' } } });
  });

  async function runWithHeldLock(releaseAfterMs: number | null, ...args: string[]) {
    const lock = path.join(devflowDir, PROXY_UPDATE_LOCK_NAME);
    const holder = path.join(lock, 'holder');
    await fs.mkdir(lock, { mode: 0o700 });
    await fs.writeFile(holder, `${process.pid} ${'a'.repeat(32)}`, { mode: 0o600 });

    const realTimeout = globalThis.setTimeout;
    let waited = 0;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((wake, delay, ...values) => {
      if (delay !== PROXY_LOCK_POLL_MS) return realTimeout(wake, delay, ...values);
      waited += delay;
      if (waited === releaseAfterMs) {
        unlinkSync(holder);
        rmdirSync(lock);
      }
      return realTimeout(wake, 0, ...values);
    });
    return { ...await run(...args), waited };
  }

  const lockCases = [
    { flag: '--reset', args: ['--reset', '--yes'], agents: {} },
    { flag: '--set', args: ['--set', 'code', '--model', 'opus'], agents: { code: { model: 'opus' } } },
  ];

  it.each(lockCases)('$flag saves after a background check that takes more than two seconds', async ({ args, agents }) => {
    const result = await runWithHeldLock(2_025, ...args);

    expect(result.exitCode, result.out).toBeUndefined();
    expect(result.waited).toBe(2_025);
    expect(result.out.match(/Waiting for a background check to finish/g)).toHaveLength(1);
    expect(await readMapping()).toEqual({ version: 1, agents });
  });

  it.each(lockCases)('$flag exits without saving if the lock stays busy past the full wait', async ({ args }) => {
    const result = await runWithHeldLock(null, ...args);

    expect(result.waited).toBe(32_000);
    expect(result.exitCode).toBe(1);
    expect(result.out).toContain('another devflow proxy update is running');
    expect(result.out.match(/Waiting for a background check to finish/g)).toHaveLength(1);
    expect(result.out).not.toMatch(/Reset complete|Updated \d+ agent/);
    await expect(fs.access(mappingFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([['--reset', '--yes'], ['--set', 'code', '--model', 'opus']])('reports a failed reapply for %s without a completion line', async (...args) => {
    // An installed agent with a directory in place of its file fails the reapply.
    await fs.mkdir(path.join(installDir, 'code.md'));

    const result = await run(...args);

    expect(result.exitCode).toBe(1);
    expect(result.out).not.toMatch(/Reset complete|Updated \d+ agent/);
  });

  // -------------------------------------------------------------------------
  // The six-agent rename: `--set <old slug>` rewrites to the new slug
  // -------------------------------------------------------------------------

  describe('a retired agent slug', () => {
    // The file holds a stale entry under the old key, the state a machine is in before its
    // first `init` after the upgrade. Reading it canonicalises the key, so the new slug is a
    // known mapping key and the validation that follows does not depend on the registry.
    const RENAMED: ReadonlyArray<readonly [string, string]> = [
      ['code-fix', 'fix'],
      ['code-edit', 'refactor'],
      ['scrutinize', 'harden'],
      ['simplify', 'polish'],
      ['diagnose', 'debug'],
      ['learning', 'curate'],
    ];

    it.each(RENAMED)('--set %s stores the setting under %s and says the agent was renamed', async (oldSlug, newSlug) => {
      await fs.writeFile(mappingFile, JSON.stringify({ version: 1, agents: { [oldSlug]: { effort: 'high' } } }), 'utf-8');

      const result = await run('--set', oldSlug, '--model', 'opus');

      expect(result.exitCode).toBeUndefined();
      expect(result.out).toContain(`Agent '${oldSlug}' has been renamed to '${newSlug}' — using canonical name.`);
      expect(await readMapping()).toEqual({ version: 1, agents: { [newSlug]: { model: 'opus', effort: 'high' } } });
    });

    it.each(RENAMED)('--set %s on a machine with no mapping file stores the setting under %s', async (oldSlug, newSlug) => {
      const result = await run('--set', oldSlug, '--model', 'opus');

      expect(result.exitCode).toBeUndefined();
      expect(result.out).toContain(`Agent '${oldSlug}' has been renamed to '${newSlug}' — using canonical name.`);
      expect(await readMapping()).toEqual({ version: 1, agents: { [newSlug]: { model: 'opus' } } });
    });

    it('--set code-fix --model opus leaves the other agents alone', async () => {
      await fs.writeFile(
        mappingFile,
        JSON.stringify({ version: 1, agents: { 'code-fix': { effort: 'high' }, code: { model: 'sonnet' } } }),
        'utf-8',
      );

      await run('--set', 'code-fix', '--model', 'opus');

      expect(await readMapping()).toEqual({
        version: 1,
        agents: { fix: { model: 'opus', effort: 'high' }, code: { model: 'sonnet' } },
      });
    });
  });

  // -------------------------------------------------------------------------
  // D-WORKER-AGENTS
  // -------------------------------------------------------------------------

  describe('the memory worker', () => {
    it('--list prints a memory row after the agent rows: claude-sonnet-5-5, default (high), worker', async () => {
      const result = await run('--list');

      const lines = result.out.split('\n');
      const memoryAt = lines.findIndex(l => l.startsWith('memory'));
      expect(memoryAt, `no memory row in:\n${result.out}`).toBeGreaterThan(0);
      expect(lines[memoryAt]).toMatch(/^memory\s+claude-sonnet-5-5\s+Claude\s+default\s+default \(high\)\s+worker$/);
      const agentRows = lines.slice(1, memoryAt).filter(l => l.trim() !== '');
      expect(agentRows.length, 'agent rows must precede the worker row').toBeGreaterThan(10);
      expect(agentRows.some(l => l.startsWith('memory'))).toBe(false);
    });

    it('--list footer totals are the same with and without an agents.memory entry', async () => {
      const footer = (out: string): string => out.split('\n').find(l => / installed · /.test(l)) ?? '';
      const bare = footer((await run('--list')).out);

      await run('--set', 'memory', '--model', 'sonnet', '--effort', 'medium');
      const configured = footer((await run('--list')).out);

      expect(bare).toMatch(/^\d+\/\d+ installed · 0 configured/);
      expect(configured).toBe(bare);
    });

    it('--set memory --model sonnet --effort medium persists agents.memory and writes no memory.md', async () => {
      const result = await run('--set', 'memory', '--model', 'sonnet', '--effort', 'medium');

      expect(result.exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({
        version: 1,
        agents: { memory: { model: 'sonnet', effort: 'medium' } },
      });
      expect(await fs.readdir(installDir), 'a worker has no installed agent file').toEqual([]);
    });

    it('--list shows the configured worker values', async () => {
      await run('--set', 'memory', '--model', 'sonnet', '--effort', 'medium');

      const line = (await run('--list')).out.split('\n').find(l => l.startsWith('memory'));

      expect(line).toMatch(/^memory\s+claude-sonnet-5-5\s+Claude\s+sonnet\s+medium\s+worker$/);
    });

    it('--reset --yes removes agents.memory', async () => {
      await run('--set', 'memory', '--model', 'sonnet');

      const result = await run('--reset', '--yes');

      expect(result.exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: {} });
    });

    it('--set memory --model claude-sonnet-4-6 is accepted', async () => {
      const result = await run('--set', 'memory', '--model', 'claude-sonnet-4-6');

      expect(result.exitCode).toBeUndefined();
      expect(await readMapping()).toEqual({ version: 1, agents: { memory: { model: 'claude-sonnet-4-6' } } });
    });

    it.each([
      ['an external model', ['--model', 'gpt-5']],
      ['a qualified Cursor model with --allow-paid', ['--model', 'cursor:free-test', '--allow-paid']],
      ['an explicit external provider with a Claude name', ['--model', 'opus', '--provider', 'cursor']],
      ['inherit as the effort', ['--effort', 'inherit']],
      ['inherit as the model', ['--model', 'inherit']],
    ])('--set memory with %s exits 1 and leaves agent-models.json byte-identical', async (_label, flags) => {
      await run('--set', 'memory', '--model', 'haiku');
      const before = await fs.readFile(mappingFile, 'utf-8');

      const result = await run('--set', 'memory', ...flags);

      expect(result.exitCode).toBe(1);
      expect(await fs.readFile(mappingFile, 'utf-8')).toBe(before);
    });

    it('a rejected first --set memory creates no agent-models.json', async () => {
      const result = await run('--set', 'memory', '--model', 'gpt-5');

      expect(result.exitCode).toBe(1);
      await expect(fs.access(mappingFile)).rejects.toThrow();
    });

    it('a hand-edited agents.memory.model of gpt-5 is dropped with a warning on read', async () => {
      await fs.writeFile(mappingFile, JSON.stringify({ version: 1, agents: { memory: { model: 'gpt-5' } } }), 'utf-8');

      const result = await run('--list');

      expect(result.out).toContain('gpt-5');
      expect(result.out).toMatch(/dropping out-of-domain model "gpt-5" for worker "memory"/);
      const line = result.out.split('\n').find(l => l.startsWith('memory'));
      expect(line).toMatch(/^memory\s+claude-sonnet-5-5\s+Claude\s+default\s/);
    });

    it('an unknown agent name is still rejected', async () => {
      const result = await run('--set', 'no-such-agent', '--model', 'sonnet');

      expect(result.exitCode).toBe(1);
      expect(result.out).toContain('memory');
    });
  });
});
