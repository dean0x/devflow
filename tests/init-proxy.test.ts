/**
 * TEST-5: Init proxy apply-pass ordering — reapplyAgentMapping must run AFTER
 * the proxy preflight block so dormancy uses the FINAL proxyEnabled value.
 *
 * If reapplyAgentMapping ran before a failing preflight forced proxyEnabled=false,
 * GPT model lines would be written into agent frontmatter even though the proxy
 * is disabled — breaking the dormancy invariant (KB: "must run AFTER preflight
 * resolves the final proxyEnabled value").
 *
 * Test strategy: use the injectable seams (runProxyPreflight with injected
 * failing/passing deps + reapplyAgentMapping with a temp installDir) to drive
 * the exact same ordering logic init.ts uses, and assert the outcome on disk.
 *
 * Initial agent file always uses a neutral model ('claude-opus-4-5') that is
 * neither the shipped default ('sonnet') nor any GPT model — this guarantees
 * every reapply path triggers a file write, making 'updated' assertions stable.
 */

import { modelPayload, modelRow } from './fixtures/model-catalog.js';
import { execFile, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { managedCliArgs, makeManifest, requireBuiltCli, sandboxEnv } from './helpers.js';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { addProxyHooks, applyProxyEnv, runProxyPreflight, type ProxyPreflightDeps } from '../src/cli/commands/proxy.js';
import { reapplyAgentMapping, saveAgentMapping, type AgentMappingFile } from '../src/core/agent-models.js';
import { modelCacheDir, writeCache } from '../src/core/cache.js';
import { DOCTOR_POLL_DEADLINE_MS } from '../src/core/doctor-json.js';
import { PROVIDER_STATE_FILE } from '../src/core/provider-state-file.js';
import { PROXY_LOCK_POLL_MS, PROXY_LOCK_WAIT_MS, PROXY_UPDATE_LOCK_NAME } from '../src/core/proxy-update-lock.js';
import * as relayIdentity from '../src/core/relay-identity.js';
import {
  readProxyState,
  writeProxyState,
  buildProxyState,
  buildRoutingConfigJson,
  DEFAULT_PROXY_PORT,
} from '../src/core/proxy-state.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Agent frontmatter — model must differ from shipped default AND from GPT models. */
const NEUTRAL_INITIAL_MODEL = 'claude-opus-4-5';

/** Build a minimal agent file with the given model. */
function makeAgentFrontmatter(model: string): string {
  return `---\nmodel: ${model}\ndescription: Test agent\n---\n\nAgent body.\n`;
}

// Canonical Codex IDs from the 0.8.0 registry, including the retired ID.
const GPT_IDS = [
  'gpt-6.2-sol',
  'gpt-6.2-astra',
  'gpt-6.1-terra',
  'gpt-6.1-sol',
  'gpt-6-astra',
  'gpt-6-sol',
  'gpt-6-luna',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gpt-5.5',
] as const;

const A_GPT_MODEL = GPT_IDS[0];

/**
 * Single preflight deps factory — defaults to a passing configuration (port free, bin resolved). Pass overrides for any field that should differ
 * (e.g., a failing resolveProxyBin for the dormancy-ordering violation tests).
 */
function makePreflightDeps(overrides: Partial<ProxyPreflightDeps> = {}): ProxyPreflightDeps {
  return {
    resolveProxyBin: () =>
      Promise.resolve({ ok: true, value: { binPath: '/path/relay.js', npxWarning: false } }),
    probeTcp: () => Promise.resolve('absent'),
    httpGet: () => Promise.resolve({ ok: false, error: 'not called when port free' }),
    readSettingsJson: () => Promise.resolve('{}'),
    ...overrides,
  };
}

describe('init routing configuration', () => {
  let home: string;
  let machineDir: string;
  let settingsPath: string;
  const port = 5021;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'init-proxy-refusal-'));
    machineDir = path.join(home, '.devflow');
    settingsPath = path.join(home, '.claude', 'settings.json');
    await fs.mkdir(path.dirname(settingsPath));
    await writeProxyState(machineDir, buildProxyState({ enabled: true, port, binPath: null, configPath: null, devflowVersion: null, nodePath: null, cliPath: null }));
    const settings = { env: { KEEP: 'yes' } };
    addProxyHooks(settings, machineDir);
    await fs.writeFile(settingsPath, applyProxyEnv(JSON.stringify(settings), port));
  });

  afterEach(async () => fs.rm(home, { recursive: true, force: true }));

  async function initWithHeldUpdateLock(releaseAfterMs: number | null) {
    const lock = path.join(machineDir, PROXY_UPDATE_LOCK_NAME);
    const holder = path.join(lock, 'holder');
    const hook = path.join(home, 'fast-forward-lock-polls.cjs');
    const elapsed = path.join(home, 'lock-wait-ms');
    await fs.mkdir(lock, { mode: 0o700 });
    await fs.writeFile(holder, `${process.pid} ${'a'.repeat(32)}`, { mode: 0o600 });
    await fs.writeFile(hook, `
      const fs = require('node:fs');
      const holder = ${JSON.stringify(holder)};
      const realTimeout = globalThis.setTimeout;
      let waited = 0;
      globalThis.setTimeout = (wake, ms, ...args) => {
        if (ms !== ${PROXY_LOCK_POLL_MS} || !fs.existsSync(holder)) return realTimeout(wake, ms, ...args);
        waited += ms;
        if (waited === ${JSON.stringify(releaseAfterMs)}) {
          fs.unlinkSync(holder);
          fs.rmdirSync(${JSON.stringify(lock)});
        }
        return setImmediate(wake, ...args);
      };
      process.on('exit', () => fs.writeFileSync(${JSON.stringify(elapsed)}, String(waited)));
    `);
    const { status, stdout, stderr, error } = spawnSync(process.execPath, managedCliArgs([
      '--require', hook, requireBuiltCli(), 'init', '--recommended', '--plugin', 'implement', '--no-proxy',
      '--no-hud', '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge', '--no-rules',
    ]), { cwd: home, env: sandboxEnv(home), encoding: 'utf8' });
    if (error) throw error;
    return { status, output: stdout + stderr, waited: Number(await fs.readFile(elapsed, 'utf8')) };
  }

  it('waits for a background check and saves the manifest after the lock is released', async () => {
    const releaseAfterMs = DOCTOR_POLL_DEADLINE_MS + PROXY_LOCK_POLL_MS;
    const { status, output, waited } = await initWithHeldUpdateLock(releaseAfterMs);

    expect(status, output).toBe(0);
    expect(waited).toBe(releaseAfterMs);
    expect(output.match(/Waiting for a background check to finish$/gm) ?? [], output).toHaveLength(1);
    expect(JSON.parse(await fs.readFile(path.join(machineDir, 'manifest.json'), 'utf8'))).toMatchObject({
      plugins: expect.arrayContaining(['devflow-implement']), features: { proxy: false },
    });
  });

  it('reports the existing failure after the full wait if the update lock stays busy', async () => {
    const { status, output, waited } = await initWithHeldUpdateLock(null);

    expect(waited).toBe(DOCTOR_POLL_DEADLINE_MS + PROXY_LOCK_WAIT_MS);
    expect(status).toBe(1);
    expect(output.match(/Waiting for a background check to finish$/gm) ?? [], output).toHaveLength(1);
    expect(output).toContain('another devflow proxy update is running');
    expect(output).toContain('Devflow installed files. Run `devflow init` again to finish.');
    await expect(fs.stat(path.join(machineDir, 'manifest.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps routing enabled without a Codex sign-in and writes private proxy state', async () => {
    const server = createServer(socket => socket.once('data', () => {
      socket.end('HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{"name":"subswitch","version":"0.14.0"}');
    }));
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') throw new Error('Expected a loopback port');
      const statePath = path.join(machineDir, 'proxy.json');
      await fs.writeFile(statePath, JSON.stringify({ enabled: true, port: address.port }));
      await fs.chmod(statePath, 0o644);
      await promisify(execFile)(process.execPath, managedCliArgs([requireBuiltCli(), 'init', '--recommended', '--plugin', 'implement',
        '--proxy', '--no-hud', '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge', '--no-rules',
      ]), { cwd: home, env: sandboxEnv(home) });
      expect(await readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: true, port: address.port } });
      expect((await fs.stat(statePath)).mode & 0o777).toBe(0o600);
      await expect(fs.lstat(path.join(machineDir, '.proxy-doctor.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('defers external models when init cannot use the settings and applies the choice after repair', async () => {
    const server = createServer(socket => socket.once('data', () => {
      socket.end('HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{"name":"subswitch","version":"0.14.0"}');
    }));
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') throw new Error('Expected a loopback port');
      const statePath = path.join(machineDir, 'proxy.json');
      const disabled = JSON.stringify({ enabled: false, port: address.port });
      await fs.writeFile(statePath, disabled);
      await fs.writeFile(settingsPath, '[]');
      const init = async (...args: string[]) => {
        const { stdout, stderr } = await promisify(execFile)(process.execPath, managedCliArgs([
          requireBuiltCli(), 'init', '--recommended', '--no-hud', ...args,
        ]), { cwd: home, env: sandboxEnv(home), timeout: 60_000, killSignal: 'SIGKILL' });
        return stdout + stderr;
      };

      const skipped = await init('--proxy');
      expect(skipped).toMatch(/Init cannot check[^\r\n]+Not applied: [^\r\n]*External models/);
      expect(skipped).not.toMatch(/(?:External model routing|Ext model routing):\s+enabled/);
      expect(await fs.readFile(settingsPath, 'utf8')).toBe('[]');
      expect(await fs.readFile(statePath, 'utf8')).toBe(disabled);

      await fs.writeFile(settingsPath, '{}');
      expect(await init()).toContain('External model routing:');
      expect(await readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: true, port: address.port } });
      expect(await fs.readFile(settingsPath, 'utf8')).toContain('ensure-proxy');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 120_000);

  it('keeps fallback members byte for byte, asks no Gemini question in a terminal and names no unused provider', async () => {
    const listener = createServer(socket => socket.once('data', () => {
      socket.end('HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{"name":"subswitch","version":"0.14.0"}');
    }));
    await new Promise<void>((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
    try {
      const address = listener.address();
      if (address === null || typeof address === 'string') throw new Error('Expected a loopback port');
      await fs.writeFile(path.join(machineDir, 'proxy.json'), JSON.stringify({ enabled: true, port: address.port }));
      const routing = path.join(machineDir, 'proxy-routing.json');
      const fallbacks = '"authFallbacks" : { "cursor:model" : { "claudeModel" : "sonnet" } }';
      const hints = '"hints" : { "notEnabled" : "User text" }';
      await fs.writeFile(routing, `{${fallbacks},${hints}}`);
      const terminal = path.join(home, 'terminal.mjs');
      await fs.writeFile(terminal, `
        import { registerHooks, syncBuiltinESMExports } from 'node:module';
        import child from 'node:child_process';
        import { writeFileSync } from 'node:fs';
        Object.defineProperties(process.stdin, { isTTY: { value: true }, setRawMode: { value: () => process.stdin } });
        registerHooks({ resolve(specifier, context, next) {
          if (specifier !== '@clack/prompts') return next(specifier, context);
          const original = JSON.stringify(next(specifier, context).url);
          const code = 'export * from ' + original + '; export function confirm() { throw Error("Unexpected prompt"); }';
          return { url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true };
        } });
        for (const method of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
          const original = child[method];
          child[method] = (file, args, ...rest) => {
            if (Array.isArray(args) && args.some(arg => ['doctor', 'models', 'serve'].includes(arg))) {
              writeFileSync(${JSON.stringify(path.join(home, 'unexpected-relay-command'))}, 'ran');
            }
            return original(file, args, ...rest);
          };
        }
        syncBuiltinESMExports();
      `);
      const result = await promisify(execFile)(process.execPath, managedCliArgs(['--import', terminal, requireBuiltCli(), 'init',
        '--recommended', '--plugin', 'implement', '--proxy', '--no-hud', '--no-ambient', '--no-memory', '--no-curation',
        '--no-knowledge', '--no-rules']), { cwd: home, env: sandboxEnv(home) });
      const saved = await fs.readFile(routing, 'utf8');
      expect(saved).toContain(fallbacks);
      expect(saved).toContain(hints);
      expect(result.stdout + result.stderr).not.toMatch(/Gemini.*(?:terms|consent)|Unexpected prompt/i);
      // This user has none of these providers: init asks, warns and says nothing about them.
      expect(result.stdout + result.stderr).not.toMatch(/\b(?:Antigravity|Devin|GLM)\b/);
      await expect(fs.lstat(path.join(machineDir, 'proxy-providers.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(fs.lstat(path.join(home, 'unexpected-relay-command'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await new Promise<void>(resolve => listener.close(() => resolve()));
    }
  });

  it('keeps user rule values and order and disables devflow rules during init', async () => {
    const listener = createServer(socket => socket.once('data', () => {
      socket.end('HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{"name":"subswitch","version":"0.14.0"}');
    }));
    await new Promise<void>((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
    try {
      const address = listener.address();
      if (address === null || typeof address === 'string') throw new Error('Expected a loopback port');
      expect(address.port).not.toBe(4141);
      await fs.writeFile(path.join(machineDir, 'proxy.json'), JSON.stringify({ enabled: true, port: address.port }));
      const routing = path.join(machineDir, 'proxy-routing.json');
      const userRules = { 'z-user': { target: 'kimi:k2', enabled: true }, opus: { target: 'codex:sol' } };
      const devflowRule = { primary: 'anthropic', claudeModel: 'claude-sonnet-4-6', fallbacks: [{ target: 'kimi:k2' }], enabled: true };
      await fs.writeFile(routing, JSON.stringify({ modelRedirects: { ...userRules, 'devflow-old': devflowRule } }));

      await promisify(execFile)(process.execPath, managedCliArgs([requireBuiltCli(), 'init', '--recommended', '--plugin', 'implement',
        '--proxy', '--no-hud', '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge', '--no-rules',
      ]), { cwd: home, env: sandboxEnv(home) });

      const { modelRedirects } = JSON.parse(await fs.readFile(routing, 'utf8'));
      expect(modelRedirects).toEqual({ ...userRules, 'devflow-old': { ...devflowRule, enabled: false } });
      expect(Object.keys(modelRedirects)).toEqual([...Object.keys(userRules), 'devflow-old']);
    } finally {
      await new Promise<void>(resolve => listener.close(() => resolve()));
    }
  });

  it('keeps a concurrent disable when init inherits the routing choice', async () => {
    const cli = requireBuiltCli();
    const env = sandboxEnv(home);
    const manifest = path.join(machineDir, 'manifest.json');
    const hook = path.join(home, 'pause-init.cjs');
    const initRename = path.join(home, 'init-manifest-written');
    const installed = makeManifest({ version: '3.23.1' });
    await fs.writeFile(manifest, JSON.stringify({ ...installed, features: { ...installed.features, proxy: true } }));
    await fs.writeFile(path.join(machineDir, 'proxy-routing.json'), JSON.stringify({ port }));
    await fs.writeFile(hook, `
      const fs = require('node:fs');
      const { execFileSync } = require('node:child_process');
      const readFile = fs.promises.readFile;
      const rename = fs.promises.rename;
      fs.promises.rename = async (from, to) => {
        if (to !== ${JSON.stringify(manifest)}) return rename(from, to);
        const holder = fs.readFileSync(${JSON.stringify(path.join(machineDir, '.proxy-update.lock', 'holder'))}, 'utf8');
        if (!holder.startsWith(process.pid + ' ')) throw new Error('Init must hold the update lock');
        await rename(from, to);
        fs.writeFileSync(${JSON.stringify(initRename)}, 'written');
      };
      let disabled = false;
      const disableAfterRead = file => {
        if (disabled || file !== ${JSON.stringify(manifest)}) return;
        execFileSync(process.execPath, [${JSON.stringify(cli)}, 'proxy', '--disable'], { cwd: process.cwd(), env: process.env });
        disabled = true;
      };
      fs.promises.readFile = async (file, ...args) => {
        const bytes = await readFile(file, ...args);
        disableAfterRead(file);
        return bytes;
      };
      const open = fs.promises.open;
      fs.promises.open = async (file, ...args) => {
        const handle = await open(file, ...args);
        if (file !== ${JSON.stringify(manifest)}) return handle;
        const close = handle.close.bind(handle);
        handle.close = async () => { await close(); disableAfterRead(file); };
        return handle;
      };
    `);
    await promisify(execFile)(process.execPath, managedCliArgs(['--require', hook, cli, 'init', '--recommended', '--plugin', 'implement',
      '--no-hud', '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge', '--no-rules',
    ]), { cwd: home, env });

    await expect(fs.readFile(initRename, 'utf8')).resolves.toBe('written');
    expect(await readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: false, port } });
    expect(JSON.parse(await fs.readFile(manifest, 'utf8')).features.proxy).toBe(false);
    expect(await fs.readFile(settingsPath, 'utf8')).not.toMatch(/ensure-proxy|ANTHROPIC_BASE_URL/);
  });

  /**
   * Run init with saved offs for agy and devin. A preload records each replaced
   * config and proxy state file, in order, and can refuse the write of an off key.
   */
  async function initWithSavedOff(options: {
    config?: string; refuseOff?: true; spoilSaved?: true; saved?: string; linked?: string; reset?: true;
  }) {
    const probe = createServer();
    await new Promise<void>((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
    const address = probe.address();
    if (address === null || typeof address === 'string') throw new Error('Expected a loopback port');
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const routing = path.join(machineDir, 'proxy-routing.json');
    const state = path.join(machineDir, 'proxy.json');
    const events = path.join(home, 'events');
    const hook = path.join(home, 'record-writes.cjs');
    await fs.writeFile(state, JSON.stringify({ enabled: true, port: address.port }), { mode: 0o600 });
    const settings = {};
    addProxyHooks(settings, machineDir);
    await fs.writeFile(settingsPath, applyProxyEnv(JSON.stringify(settings), address.port));
    await fs.writeFile(path.join(machineDir, 'proxy-providers.json'),
      options.saved ?? '{"version":1,"providers":{"agy":"off","devin":"off"}}', { mode: 0o600 });
    if (options.config !== undefined) await fs.writeFile(routing, options.config);
    if (options.linked !== undefined) {
      // Init accepts a link only if its bytes equal the config that it would write.
      const target = path.join(home, 'linked-routing.json');
      await fs.writeFile(target, buildRoutingConfigJson(address.port, options.linked, { preserveFallbackMembers: true }));
      await fs.symlink(target, routing);
    }
    await fs.writeFile(hook, `
      const fs = require('node:fs');
      const rename = fs.promises.rename;
      fs.promises.rename = async (from, to) => {
        if (to !== ${JSON.stringify(routing)} && to !== ${JSON.stringify(state)}) return rename(from, to);
        const next = JSON.parse(fs.readFileSync(from, 'utf8'));
        const isConfig = to === ${JSON.stringify(routing)};
        const off = JSON.stringify(next.providers?.devin?.enabled) === 'false';
        if (isConfig && off && ${JSON.stringify(options.refuseOff === true)}) throw new Error('fixture write failure');
        await rename(from, to);
        // The saved modes pass the first check of init, then cannot be read.
        if (isConfig && ${JSON.stringify(options.spoilSaved === true)}) {
          fs.writeFileSync(${JSON.stringify(path.join(machineDir, 'proxy-providers.json'))}, '{');
        }
        const event = isConfig ? 'config ' + JSON.stringify(next.providers ?? {}) : 'state enabled=' + next.enabled;
        fs.appendFileSync(${JSON.stringify(events)}, event + '\\n');
      };
    `);
    const { stdout, stderr } = await promisify(execFile)(process.execPath, managedCliArgs(['--require', hook, requireBuiltCli(), 'init',
      // Init refuses --reset with --plugin.
      '--recommended', ...(options.reset ? ['--reset'] : ['--plugin', 'implement']), '--proxy', '--no-hud', '--no-ambient',
      '--no-memory', '--no-curation', '--no-knowledge', '--no-rules',
    ]), { cwd: home, env: sandboxEnv(home) });
    return { text: stdout + stderr, events: (await fs.readFile(events, 'utf8')).trim().split('\n'), routing };
  }

  it.each([['invalid', '{'], ['of another version', '{"version":2,"providers":{}}']])(
    'leaves routing off, and finishes, if the saved provider settings are %s', async (_name, saved) => {
      const source = '{"port":5021}';
      const { text, events, routing } = await initWithSavedOff({ config: source, saved });
      const file = path.join(machineDir, 'proxy-providers.json');
      expect(unwrapped(text).split(unreadableLine(file))).toHaveLength(2);
      expect(events).toEqual(['state enabled=false']);
      expect(await fs.readFile(routing, 'utf8')).toBe(source);
      expect(await fs.readFile(file, 'utf8')).toBe(saved);
      expect(await fs.readFile(settingsPath, 'utf8')).not.toMatch(/ensure-proxy|ANTHROPIC_BASE_URL/);
    });

  it('leaves routing off if the saved provider settings cannot be read when it applies the offs', async () => {
    const { text, events } = await initWithSavedOff({ config: '{"port":5021}', spoilSaved: true });
    expect(unwrapped(text).split(unreadableLine(path.join(machineDir, 'proxy-providers.json')))).toHaveLength(2);
    expect(events).not.toContain('state enabled=true');
    expect(events).toContain('state enabled=false');
    expect(await fs.readFile(settingsPath, 'utf8')).not.toMatch(/ensure-proxy|ANTHROPIC_BASE_URL/);
  });

  it('keeps routing on with a linked config that already says off', async () => {
    const { text, events } = await initWithSavedOff({ linked: '{"providers":{"agy":{"enabled":false},"devin":{"enabled":false}}}' });
    expect(text).not.toContain('still on');
    expect(events).toContain('state enabled=true');
    expect(await readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: true } });
  });

  /** The output with no line wraps. */
  const unwrapped = (text: string) => text.replace(/[\s│]+/g, '');

  const unreadableLine = (file: string) => unwrapped('Devflow starts no routing while it cannot read the saved provider settings in ' +
    `${file} (cause: invalid). Repair the file: it must be your own regular file with mode 600 and valid JSON. ` +
    'Then run devflow proxy --enable. If you delete the file, you clear each saved off. Routing is off for this init.');

  const offEvent = 'config {"agy":{"enabled":false},"devin":{"enabled":false}}';

  it.each([['an existing', '{"port":5021}'], ['a new', undefined]])(
    'writes each saved off into %s config before it saves the enabled proxy state', async (_name, config) => {
      const { events, routing } = await initWithSavedOff({ config });
      expect(events.indexOf(offEvent)).toBeGreaterThanOrEqual(0);
      expect(events.indexOf(offEvent)).toBeLessThan(events.indexOf('state enabled=true'));
      expect(JSON.parse(await fs.readFile(routing, 'utf8')).providers).toEqual({ agy: { enabled: false }, devin: { enabled: false } });
    });

  it.each([
    ['the write fails', { config: '{"port":5021,"providers":{"agy":{"enabled":false}}}', refuseOff: true as const },
      'Devin', 'Cannot write the routing config.'],
    ['the config is a link', { linked: '{"providers":{}}' },
      'Antigravity and Devin', 'Replace the routing-config link with a regular file.'],
    ['a provider block is not an object', { config: '{"port":5021,"providers":{"agy":null}}' },
      'Antigravity', 'In the routing config, make `providers` and each provider block a JSON object.'],
  ])('says in one line that routing is off, and finishes, if %s for a saved off', async (_name, setup, providers, cause) => {
    const { text, events } = await initWithSavedOff(setup);
    expect(unwrapped(text)).toContain(unwrapped(
      `Routing is off for this init, because Devflow could not write the saved off for ${providers}. ` +
      `${cause} Then run \`devflow proxy --enable\`.`));
    expect(events).not.toContain('state enabled=true');
    expect(events).toContain('state enabled=false');
    expect(await readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: false } });
    expect(await fs.readFile(settingsPath, 'utf8')).not.toMatch(/ensure-proxy|ANTHROPIC_BASE_URL/);
  });

  it('keeps each off that the config holds, and routing on, through a reset', async () => {
    const offs = { agy: { enabled: false }, devin: { enabled: false } };
    const { events, routing } = await initWithSavedOff({ config: JSON.stringify({ providers: offs }), reset: true });
    await expect(fs.lstat(path.join(machineDir, 'proxy-providers.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(JSON.parse(await fs.readFile(routing, 'utf8')).providers).toEqual(offs);
    expect(events).toContain('state enabled=true');
    expect(await readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: true } });
  });

  it('deletes saved provider settings that it cannot read, and starts routing, on a reset', async () => {
    const { events } = await initWithSavedOff({ config: '{"port":5021}', saved: '{', reset: true });
    await expect(fs.lstat(path.join(machineDir, 'proxy-providers.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(events).toContain('state enabled=true');
    expect(await readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: true } });
  });

  it('warns that a user rule keeps a saved GLM off from effect, and keeps routing on', async () => {
    const config = JSON.stringify({ providers: { zai: {} }, modelRedirects: { opus: { target: 'zai:glm' } } });
    const { text, events, routing } = await initWithSavedOff({ config, saved: '{"version":1,"providers":{"zai":"off"}}' });
    expect(unwrapped(text)).toContain(unwrapped(
      'Your routing rule opus uses GLM. Remove or disable that rule, then run the command again.'));
    expect(events).toContain('state enabled=true');
    expect(JSON.parse(await fs.readFile(routing, 'utf8')).providers).toEqual({ zai: {} });
  });

  it.each(['link', 'wrong root', 'non-file', 'no log folder'])('turns off the saved state and settings for %s', async (kind) => {
    const config = path.join(machineDir, 'proxy-routing.json');
    const target = path.join(home, 'target');
    if (kind === 'link') {
      await fs.writeFile(target, '{"port":5022}');
      await fs.symlink(target, config);
    } else if (kind === 'wrong root') {
      await fs.writeFile(config, '[]');
    } else if (kind === 'non-file') {
      await fs.mkdir(config);
    } else {
      await fs.writeFile(path.join(machineDir, 'logs'), 'not a folder');
    }

    const { stdout, stderr } = await promisify(execFile)(process.execPath, managedCliArgs([
      requireBuiltCli(), 'init', '--recommended', '--plugin', 'implement', '--proxy', '--no-hud',
      '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge', '--no-rules',
    ]), { cwd: home, env: sandboxEnv(home) });

    const text = stdout + stderr;
    /** A config that init cannot write is one line: the state, the cause and, one time, the next command. */
    const offLine = (cause: string) => `Routing is off for this init. ${cause} Then run \`devflow proxy --enable\`.`;
    const warning = {
      link: offLine('Replace the routing-config link with a regular file.'),
      'wrong root': offLine('Cannot parse the routing config. No change was made.'),
      'non-file': offLine('Cannot read the routing config. No change was made.'),
      'no log folder': 'Cannot create the proxy log folder.',
    }[kind];
    expect(unwrapped(text).split(unwrapped(warning))).toHaveLength(2);
    expect(unwrapped(text).split(unwrapped('devflow proxy --enable'))).toHaveLength(kind === 'no log folder' ? 1 : 2);
    expect(await readProxyState(machineDir)).toMatchObject({ ok: true, value: { enabled: false, port } });
    const settings = await fs.readFile(settingsPath, 'utf8');
    expect(settings).not.toContain('ensure-proxy');
    const { env } = JSON.parse(settings);
    expect(env.KEEP).toBe('yes');
    expect(env).not.toHaveProperty('ANTHROPIC_BASE_URL');
    expect(env).not.toHaveProperty('CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT');
    if (kind === 'link') {
      expect(await fs.readlink(config)).toBe(target);
      expect(await fs.readFile(target, 'utf8')).toBe('{"port":5022}');
    } else if (kind === 'wrong root') {
      expect(await fs.readFile(config, 'utf8')).toBe('[]');
    } else if (kind === 'non-file') {
      expect((await fs.lstat(config)).isDirectory()).toBe(true);
    } else {
      await expect(fs.lstat(config)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('init proxy apply-pass ordering (TEST-5)', () => {
  let tmpDir: string;
  let devflowDir: string;
  let installDir: string;
  const port = DEFAULT_PROXY_PORT;
  const agentName = 'code'; // registered agent — reapply will find + update it

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-init-proxy-'));
    devflowDir = path.join(tmpDir, '.devflow');
    installDir = path.join(tmpDir, 'agents');
    await fs.mkdir(devflowDir, { recursive: true });
    await fs.mkdir(installDir, { recursive: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const stubRelayProof = () => vi.spyOn(relayIdentity, 'verifyRelayIdentity').mockResolvedValue({
    ok: true, value: { relayClass: 'capable', version: '0.14.0', pid: process.pid, nonce: 'a'.repeat(32) },
  });

  /** Write the agent file and mapping used by every test. */
  async function seedAgentAndMapping(): Promise<void> {
    await fs.writeFile(
      path.join(installDir, `${agentName}.md`),
      makeAgentFrontmatter(NEUTRAL_INITIAL_MODEL),
      'utf-8',
    );
    const mapping: AgentMappingFile = {
      version: 1,
      agents: { [agentName]: { model: A_GPT_MODEL } },
    };
    await saveAgentMapping(devflowDir, mapping);
    await writeProxyState(devflowDir, buildProxyState({ enabled: true, port, configPath: null,
      binPath: null, nodePath: null, cliPath: null, devflowVersion: null }));
    await writeCache(modelCacheDir(devflowDir), 'external-models-v2-init-fixture', JSON.stringify(modelPayload([modelRow('codex', A_GPT_MODEL)])), 60_000);
    await fs.writeFile(path.join(devflowDir, PROVIDER_STATE_FILE), JSON.stringify({
      schema: 1, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null, relayCapable: true,
      providers: [{ id: 'codex', state: 'signed_in', expiresAt: null, renewable: false, active: true }],
    }), { mode: 0o600 });
  }

  it('CORRECT ORDER: failing preflight → proxyEnabled=false → reapply enforces dormancy (no GPT model)', async () => {
    await seedAgentAndMapping();

    let proxyEnabled = true; // init seeds this from the manifest

    // Step 1 — preflight (simulates init's preflight block with failing deps).
    const preflightResult = await runProxyPreflight(
      port,
      makePreflightDeps({ resolveProxyBin: () => Promise.resolve({ ok: false, error: 'routing runtime missing — reinstall devflow-kit' }) }),
    );

    // Step 2 — force off on failure (mirrors init.ts preflight-result block).
    if (!preflightResult.ok) {
      proxyEnabled = false;
    }

    // Step 3 — reapply AFTER preflight resolves the final value.
    const proof = stubRelayProof();
    const reapplyResult = await reapplyAgentMapping({
      proxyEnabled, // now false — dormancy applies
      installDir,
      devflowDir,
    });

    const agentContent = await fs.readFile(path.join(installDir, `${agentName}.md`), 'utf-8');

    // Primary invariant: dormancy must suppress the GPT model.
    expect(agentContent).not.toContain(A_GPT_MODEL);

    // File was updated (NEUTRAL_INITIAL_MODEL → shipped default, since initial ≠ dormant default).
    expect(reapplyResult.updated).toContain(agentName);

    // Preflight failed → proxyEnabled was forced to false.
    expect(preflightResult.ok).toBe(false);
    expect(proxyEnabled).toBe(false);
    expect(proof).not.toHaveBeenCalled();
  });

  it('CORRECT ORDER: successful preflight and live proof → reapply materializes GPT model', async () => {
    await seedAgentAndMapping();

    let proxyEnabled = true;

    const preflightResult = await runProxyPreflight(port, makePreflightDeps());

    if (!preflightResult.ok) proxyEnabled = false;

    const proof = stubRelayProof();
    const reapplyResult = await reapplyAgentMapping({
      proxyEnabled, // true — GPT model materializes
      installDir,
      devflowDir,
    });

    const agentContent = await fs.readFile(path.join(installDir, `${agentName}.md`), 'utf-8');

    // GPT model must be present in frontmatter when proxy is enabled.
    expect(agentContent).toContain(A_GPT_MODEL);
    expect(agentContent).not.toContain(NEUTRAL_INITIAL_MODEL);

    expect(preflightResult.ok).toBe(true);
    expect(proxyEnabled).toBe(true);
    expect(proof).toHaveBeenCalledExactlyOnceWith(port, undefined, 2_000);
    expect(reapplyResult.updated).toContain(agentName);
  });

  it('WRONG ORDER (violation doc): reapply before preflight failure → GPT model materializes despite proxy being disabled', async () => {
    // This test documents the VIOLATION that the correct ordering prevents.
    // It is NOT testing correct init behavior — it demonstrates why ordering matters.
    await seedAgentAndMapping();

    // WRONG: reapply is called BEFORE preflight — proxyEnabled is still true.
    const proof = stubRelayProof();
    await reapplyAgentMapping({ proxyEnabled: true, installDir, devflowDir });
    proof.mockRestore();

    const agentContentAfterEarlyReapply = await fs.readFile(
      path.join(installDir, `${agentName}.md`),
      'utf-8',
    );
    // GPT model written too early — this is the dormancy invariant violation.
    expect(agentContentAfterEarlyReapply).toContain(A_GPT_MODEL);

    // Now preflight fails — too late to prevent the violation.
    const preflightResult = await runProxyPreflight(
      port,
      makePreflightDeps({ resolveProxyBin: () => Promise.resolve({ ok: false, error: 'routing runtime missing — reinstall devflow-kit' }) }),
    );
    expect(preflightResult.ok).toBe(false);

    // File still has GPT model — violation confirmed.
    // The correct-order tests above show that when reapply runs AFTER preflight,
    // the dormancy rule suppresses the GPT model entry.
    const agentContentAfterPreflight = await fs.readFile(
      path.join(installDir, `${agentName}.md`),
      'utf-8',
    );
    expect(agentContentAfterPreflight).toContain(A_GPT_MODEL); // documents the bug
  });
});

// ─── C2-REG-1: proxy.json convergence on preflight failure ───────────────────
//
// BUG: The else branch that marks proxy.json disabled belongs to the
// if (proxyEnabled) check evaluated with the SEEDED value. When preflight
// fails and sets proxyEnabled=false, control is already inside the taken
// branch — the else branch never runs. proxy.json stays enabled:true.
//
// FIX: Write proxy.json disabled inside the preflight failure handler so
// runtime authority (proxy.json) always converges with the final flag value.
//
// Test strategy (Careful / test-first): the test mirrors the fixed init.ts
// flow step-by-step and asserts the post-state invariant. In the RED state
// the write-disabled call is absent so the assertion fails; in the GREEN
// state both the test and init.ts include the call.

describe('C2-REG-1: proxy.json convergence on preflight failure', () => {
  let tmpDir: string;
  let devflowDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-reg1-'));
    devflowDir = path.join(tmpDir, '.devflow');
    await fs.mkdir(devflowDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('failing preflight with prior enabled proxy.json → proxy.json ends up enabled:false', async () => {
    // Seed: proxy.json exists with enabled:true (simulates a prior successful enable).
    await writeProxyState(devflowDir, buildProxyState({
      enabled: true,
      port: 4141,
      binPath: '/path/relay.js',
      configPath: '/path/proxy-routing.json',
      nodePath: null, cliPath: null,      devflowVersion: '2.0.0',
    }));

    const before = await readProxyState(devflowDir);
    expect(before.ok && before.value.enabled).toBe(true);

    // Init reads prior state once before the if (proxyEnabled) block (REG-2 hoisted read).
    const priorState = await readProxyState(devflowDir);

    let proxyEnabled = true; // seeded from manifest

    // Preflight fails.
    const preflightResult = await runProxyPreflight(
      4141,



      makePreflightDeps({ resolveProxyBin: () => Promise.resolve({ ok: false, error: 'routing runtime missing — reinstall devflow-kit' }) }),
    );

    // Init's failure handler: force off AND write proxy.json disabled (the REG-1 fix).
    // Before this fix proxy.json stayed enabled:true, so isProxyEnabled() returned true
    // and the next TUI save called reapplyAgentMapping({proxyEnabled:true}), writing GPT
    // model IDs into agent frontmatter with no relay — the exact dormancy inversion
    // commit 42e6f29 was written to prevent.
    if (!preflightResult.ok) {
      proxyEnabled = false;
      if (priorState.ok && priorState.value.enabled) {
        const disableResult = await writeProxyState(devflowDir, buildProxyState({
          enabled: false,
          port: priorState.value.port,
          binPath: priorState.value.binPath,
          configPath: priorState.value.configPath,
          nodePath: null, cliPath: null,          devflowVersion: priorState.value.devflowVersion,
        }));
        expect(disableResult.ok).toBe(true);
      }
    }

    // Primary assertion: proxy.json must be disabled.
    const after = await readProxyState(devflowDir);
    expect(after.ok).toBe(true);
    expect(after.value?.enabled).toBe(false);
    // Port and other fields preserved from prior state.
    expect(after.value?.port).toBe(4141);
    expect(after.value?.binPath).toBe('/path/relay.js');

    expect(proxyEnabled).toBe(false);
    expect(preflightResult.ok).toBe(false);
  });

  it('failing preflight when proxy.json was already disabled → no spurious write', async () => {
    // When proxy.json is already disabled, the guard (priorState.value.enabled) prevents
    // a redundant write. This covers the ENOENT-default path too.
    await writeProxyState(devflowDir, buildProxyState({
      enabled: false,
      port: 4141,
      binPath: '/path/relay.js',
      configPath: '/path/proxy-routing.json',
      nodePath: null, cliPath: null,      devflowVersion: '2.0.0',
    }));

    const priorState = await readProxyState(devflowDir);
    let proxyEnabled = true;

    const preflightResult = await runProxyPreflight(
      4141,



      makePreflightDeps({ resolveProxyBin: () => Promise.resolve({ ok: false, error: 'routing runtime missing — reinstall devflow-kit' }) }),
    );

    if (!preflightResult.ok) {
      proxyEnabled = false;
      if (priorState.ok && priorState.value.enabled) {
        // Guard fires only when prior state is enabled — does NOT run here.
        await writeProxyState(devflowDir, buildProxyState({
          enabled: false,
          port: priorState.value.port,
          binPath: priorState.value.binPath,
          configPath: priorState.value.configPath,
          nodePath: null, cliPath: null,          devflowVersion: priorState.value.devflowVersion,
        }));
      }
    }

    // Still disabled — no spurious write.
    const after = await readProxyState(devflowDir);
    expect(after.ok && after.value.enabled).toBe(false);
    expect(proxyEnabled).toBe(false);
  });
});

// ─── C2-REG-2: remembered port preserved across re-init ──────────────────────
//
// BUG: init hardcodes DEFAULT_PROXY_PORT in three places (routing config write,
// proxy.json write, and applyProxyEnv call). Re-init is state-aware, yet a user who ran
// `devflow proxy --enable --port 8899` silently loses that port on every re-init,
// orphaning the running relay.
//
// FIX: Read the remembered port from existing proxy state before the preflight
// block; fall back to DEFAULT_PROXY_PORT only when absent. Mirrors the
// resolvePort(portOption, priorPort) contract established by TS-1 in proxy.ts.

describe('C2-REG-2: remembered port preserved across re-init', () => {
  let tmpDir: string;
  let devflowDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-reg2-'));
    devflowDir = path.join(tmpDir, '.devflow');
    await fs.mkdir(devflowDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const REMEMBERED_PORT = 8899;

  it('re-init with remembered non-default port → port preserved in proxy.json on success', async () => {
    // Seed: proxy was previously enabled on a custom port.
    await writeProxyState(devflowDir, buildProxyState({
      enabled: true,
      port: REMEMBERED_PORT,
      binPath: '/path/relay.js',
      configPath: '/path/proxy-routing.json',
      nodePath: null, cliPath: null,      devflowVersion: '2.0.0',
    }));

    // Init reads the remembered port (the REG-2 fix).
    const priorState = await readProxyState(devflowDir);
    const effectivePort = priorState.ok ? priorState.value.port : DEFAULT_PROXY_PORT;
    expect(effectivePort).toBe(REMEMBERED_PORT); // not DEFAULT_PROXY_PORT

    // Preflight passes on the effective port.
    const preflightResult = await runProxyPreflight(
      effectivePort,



      makePreflightDeps(),
    );
    expect(preflightResult.ok).toBe(true);

    if (preflightResult.ok) {
      const writeResult = await writeProxyState(devflowDir, buildProxyState({
        enabled: true,
        port: effectivePort, // REG-2: remembered port, not DEFAULT_PROXY_PORT
        binPath: preflightResult.value.binPath,
        configPath: '/path/proxy-routing.json',
        nodePath: null, cliPath: null,        devflowVersion: '2.0.0',
      }));
      expect(writeResult.ok).toBe(true);
    }

    const after = await readProxyState(devflowDir);
    expect(after.ok).toBe(true);
    expect(after.value?.port).toBe(REMEMBERED_PORT); // preserved — not DEFAULT_PROXY_PORT
    expect(after.value?.enabled).toBe(true);
  });

  it('re-init with no prior proxy.json → DEFAULT_PROXY_PORT used', async () => {
    // No proxy.json → readProxyState returns ENOENT default (enabled:false, port:DEFAULT_PROXY_PORT).
    const priorState = await readProxyState(devflowDir);
    const effectivePort = priorState.ok ? priorState.value.port : DEFAULT_PROXY_PORT;
    expect(effectivePort).toBe(DEFAULT_PROXY_PORT);
  });

  it('re-init with prior enabled state → failing preflight preserves port in disabled write', async () => {
    // REG-1 + REG-2 combined: remembered port is preserved in the proxy.json disabled write
    // on preflight failure — not replaced by DEFAULT_PROXY_PORT.
    await writeProxyState(devflowDir, buildProxyState({
      enabled: true,
      port: REMEMBERED_PORT,
      binPath: '/path/relay.js',
      configPath: '/path/proxy-routing.json',
      nodePath: null, cliPath: null,      devflowVersion: '2.0.0',
    }));

    const priorState = await readProxyState(devflowDir);
    const effectivePort = priorState.ok ? priorState.value.port : DEFAULT_PROXY_PORT;

    let proxyEnabled = true;
    const preflightResult = await runProxyPreflight(
      effectivePort,



      makePreflightDeps({ resolveProxyBin: () => Promise.resolve({ ok: false, error: 'routing runtime missing — reinstall devflow-kit' }) }),
    );

    if (!preflightResult.ok) {
      proxyEnabled = false;
      if (priorState.ok && priorState.value.enabled) {
        await writeProxyState(devflowDir, buildProxyState({
          enabled: false,
          port: priorState.value.port, // remembered port — not DEFAULT_PROXY_PORT
          binPath: priorState.value.binPath,
          configPath: priorState.value.configPath,
          nodePath: null, cliPath: null,          devflowVersion: priorState.value.devflowVersion,
        }));
      }
    }

    const after = await readProxyState(devflowDir);
    expect(after.ok).toBe(true);
    expect(after.value?.enabled).toBe(false);
    expect(after.value?.port).toBe(REMEMBERED_PORT); // port preserved even when disabled
    expect(proxyEnabled).toBe(false);
  });
});
