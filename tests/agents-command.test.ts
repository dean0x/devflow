import { modelCatalog, modelPayload, modelRow } from './fixtures/model-catalog.js';
import * as relayIdentity from '../src/core/relay-identity.js';
/**
 * Tests for src/cli/commands/agents.ts
 *
 * Strategy: import exported pure helpers from agents.ts and test them directly.
 * Commander integration (TTY detection, clack I/O) is thin and not unit-tested.
 * All tests use injected dir paths (temp dirs) — no real devflow/agent dirs.
 */

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { existsSync, promises as fs } from 'fs';
import { PassThrough } from 'node:stream';
import * as childProcess from 'node:child_process';
import { formatExternalModelsLine } from '../src/cli/commands/proxy.js';
import * as path from 'path';
import * as os from 'os';
import * as prompts from '@clack/prompts';
import { stripAnsi } from '../src/hud/colors.js';
import {
  agentsCommand,
  validateSetArgs,
  applySetMapping,
  buildListRows,
  buildWorkerListRows,
  formatListOutput,
  selectCatalog,
  mergeTuiRowsIntoMapping,
  type ListRow,
} from '../src/cli/commands/agents.js';
import { buildPickerAxes, buildRow, type AgentsViewState } from '../src/cli/agents-view/index.js';
import { reduce, rowState } from '../src/cli/agents-view/state.js';
import * as fallbackRules from '../src/core/fallback-rules.js';
import * as proxyLock from '../src/core/proxy-update-lock.js';
import * as proxyState from '../src/core/proxy-state.js';
import { PROVIDER_STATE_FILE, PROVIDER_STATE_MAX_AGE_MS, readProviderState, writeProviderState } from '../src/core/provider-state-file.js';
import * as sessionStart from '../src/provider-session-start.js';
import { parseDoctorJson, PINNED_RELAY_VERSION } from '../src/core/doctor-json.js';
import * as doctor from '../src/core/doctor-json.js';
import { refreshProviderState } from '../src/core/provider-refresh.js';
import { restartOwnedRelay, RELAY_UPGRADE_FILE } from '../src/core/relay-upgrade.js';
import { readOwnFileSync } from '../src/core/read-own-file.js';
import { writeFileAtomicExclusive } from '../src/core/fs-atomic.js';
import {
  EFFORT_LEVELS,
  findAppliedExternalAgents,
  type AgentMappingFile,
} from '../src/core/agent-models.js';
import { CLAUDE_MODEL_ALIASES } from '../src/core/external-models.js';
import * as modelDiscovery from '../src/core/model-discovery.js';
import { type ExternalModelCatalog } from '../src/core/model-discovery.js';
import { MAX_TTL_MS, modelCacheDir } from '../src/core/cache.js';
import * as terminal from '../src/cli/agents-view/terminal.js';
import { getAllAgentNames } from '../src/core/plugins.js';

vi.mock('@clack/prompts', { spy: true });
vi.mock('node:child_process', { spy: true });

// ---------------------------------------------------------------------------
// validateSetArgs
// ---------------------------------------------------------------------------

describe('validateSetArgs', () => {
  it('accepts valid claude model', () => {
    const result = validateSetArgs({ model: 'sonnet' });
    expect(result.ok).toBe(true);
  });

  it('accepts valid effort', () => {
    const result = validateSetArgs({ effort: 'high' });
    expect(result.ok).toBe(true);
  });

  it('accepts both model and effort', () => {
    const result = validateSetArgs({ model: 'opus', effort: 'max' });
    expect(result.ok).toBe(true);
  });

  it('accepts "default" as model (clears the key)', () => {
    const result = validateSetArgs({ model: 'default' });
    expect(result.ok).toBe(true);
  });

  it('accepts "default" as effort (clears the key)', () => {
    const result = validateSetArgs({ effort: 'default' });
    expect(result.ok).toBe(true);
  });

  it('accepts GPT model IDs when catalog is known', () => {
    const catalog: ExternalModelCatalog = modelCatalog([modelRow('codex', 'sol', { resolvedId: 'gpt-5.6-sol' }), modelRow('codex', 'gpt-5.5', { family: null, picker: false })]);
    for (const name of ['sol', 'gpt-5.5']) {
      const result = validateSetArgs({ model: name }, catalog);
      expect(result.ok).toBe(true);
    }
  });

  it('does not add a fallback to a saved primary with a mismatched provider', () => {
    const catalog = modelCatalog([modelRow('codex', 'sol')]);
    expect(validateSetArgs({ fallback: 'sol' }, catalog, 'code', {
      entry: { model: 'opus', provider: 'codex' },
    })).toMatchObject({ ok: false, error: expect.stringContaining('model and provider') });
  });

  it('rejects unknown model when catalog is known', () => {
    const catalog: ExternalModelCatalog = modelCatalog([modelRow('codex', 'sol', { resolvedId: 'gpt-5.6-sol' })]);
    const result = validateSetArgs({ model: 'turbo-3000' }, catalog);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('model');
    }
  });

  it('refuses an external model on a cache miss and gives a fill hint', () => {
    expect(validateSetArgs({ model: 'turbo-3000' })).toMatchObject({
      ok: false, error: expect.stringContaining('open `devflow agents`'),
    });
  });

  it.each([{ known: false } as const, modelCatalog([modelRow('codex', 'sol')])])(
    'accepts a full Claude ID with catalog %j', catalog => {
      expect(validateSetArgs({ model: 'claude-opus-5-6' }, catalog)).toMatchObject({
        ok: true, value: { model: 'claude-opus-5-6' },
      });
    },
  );

  it('rejects hostile model string on cache miss (charset validation)', () => {
    // C2-SEC-2: A string containing injection characters (newlines, YAML metacharacters)
    // must be rejected even when the catalog is unknown (cache miss). Charset validation
    // must apply at the CLI boundary regardless of catalog state — avoids a gap
    // where only a subset of paths was defended.
    const hostile = 'gpt\ntools:\n  - bash';
    const result = validateSetArgs({ model: hostile });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('model');
    }
  });

  describe('qualified models', () => {
    const catalog: ExternalModelCatalog = modelCatalog([modelRow('codex', 'codex-line', { resolvedId: 'gpt-test' }), modelRow('devin', 'devin-free', { bareName: null, modelLine: 'devin:devin-free', billing: 'included' })]);

    it.each([
      [{ provider: 'devin', model: 'devin-free' }, 'devin:devin-free', 'devin'],
      [{ model: 'codex:codex-line' }, 'codex-line', 'codex'],
      [{ provider: 'claude', model: 'opus' }, 'opus', undefined],
    ] as const)('normalizes %j to the stored pair', (args, model, provider) => {
      const result = validateSetArgs(args, catalog);
      expect(result.ok && [result.value.model, result.value.provider]).toEqual([model, provider]);
    });

    it.each([
      [{ provider: 'devin', effort: 'high' }, '--model'],
      [{ provider: 'claude', model: 'devin-free' }, 'Claude model'],
      [{ provider: 'devin', model: 'default' }, 'default'],
      [{ provider: 'devin', model: 'codex:codex-line' }, 'qualifier'],
      [{ provider: 'together', model: 'anything' }, 'together'],
      [{ model: 'devin-free' }, 'claude, codex, kimi, grok, agy, devin, zai'],
    ] as const)('refuses %j with a useful reason', (args, hint) => {
      expect(validateSetArgs(args, catalog)).toMatchObject({ ok: false, error: expect.stringContaining(hint) });
    });

    it('uses the qualified ID limit for a provider-local family, not the bare line limit', () => {
      const model = 'x'.repeat(128);
      const scoped = modelCatalog([modelRow('devin', model, { bareName: null, modelLine: `devin:${model}` })]);
      const result = validateSetArgs({ provider: 'devin', model }, scoped);
      expect(result).toMatchObject({ ok: true, value: { provider: 'devin', model: `devin:${model}` } });
      expect(validateSetArgs({ model }, scoped).ok).toBe(false);
      expect(validateSetArgs({ provider: 'devin', model: `${model}x` }, scoped).ok).toBe(false);
    });

    it('refuses a bare catalog pair from a different relay version', () => {
      expect(validateSetArgs({ model: 'codex-line' }, catalog, 'code', { relayVersion: '0.20.0' }))
        .toMatchObject({ ok: false, error: expect.stringContaining('open `devflow agents`') });
    });

    it('accepts a Devin id in the row catalog', () => {
      expect(validateSetArgs({ model: 'devin:devin-free' }, catalog)).toMatchObject({ ok: true });
    });

    it('does not use another provider’s bare alias for a routed input', () => {
      expect(validateSetArgs({ model: 'codex-line' }, catalog)).toMatchObject({ ok: true });
      expect(validateSetArgs({ model: 'devin:codex-line' }, catalog)).toMatchObject({ ok: false });
    });

    it('refuses a qualified Devin name on a cache miss', () => {
      expect(validateSetArgs({ model: 'devin:devin-free' })).toMatchObject({
        ok: false, error: expect.stringContaining('open `devflow agents`'),
      });
    });

    it('omits the compatibility flag from help', () => {
      expect(agentsCommand.helpInformation()).not.toContain('--allow-paid');
    });
  });

  it('rejects unknown effort level', () => {
    const result = validateSetArgs({ effort: 'turbo' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('effort');
    }
  });

  it('names all four options when no edit is given', () => {
    expect(validateSetArgs({})).toEqual({
      ok: false, error: 'Specify at least one of --model, --effort, --fallback or --triggers',
    });
  });

  it('offers per-agent fallback options but no main-session option', () => {
    const help = agentsCommand.helpInformation();
    expect(help).toMatch(/--fallback <models>\s+Set 1 to 3 bare or routed/);
    expect(help).toContain('--triggers <triggers>');
    expect(help).not.toMatch(/--(?:allow-paid|main-session|redirect|source)|subswitch|restart/i);
  });

  it('accepts all claude aliases', () => {
    for (const alias of CLAUDE_MODEL_ALIASES) {
      const result = validateSetArgs({ model: alias });
      expect(result.ok).toBe(true);
    }
  });

  it('accepts all effort levels', () => {
    for (const level of EFFORT_LEVELS) {
      const result = validateSetArgs({ effort: level });
      expect(result.ok).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// applySetMapping
// ---------------------------------------------------------------------------

describe('applySetMapping', () => {
  const emptyMapping: AgentMappingFile = { version: 1, agents: {} };

  it('keeps the saved pair on an effort edit and clears its provider on a model edit', () => {
    const mapping: AgentMappingFile = { version: 1, agents: { code: { model: 'opus', provider: 'cursor' } } };
    expect(applySetMapping(mapping, 'code', { effort: 'low' }).agents.code).toEqual({ model: 'opus', provider: 'cursor', effort: 'low' });
    expect(applySetMapping(mapping, 'code', { model: 'sonnet' }).agents.code).toEqual({ model: 'sonnet' });
  });

  it('adds model entry for agent', () => {
    const result = applySetMapping(emptyMapping, 'code', { model: 'opus' });
    expect(result.agents['code']?.model).toBe('opus');
  });

  it('adds effort entry for agent', () => {
    const result = applySetMapping(emptyMapping, 'code', { effort: 'high' });
    expect(result.agents['code']?.effort).toBe('high');
  });

  it('adds both model and effort', () => {
    const result = applySetMapping(emptyMapping, 'code', { model: 'sonnet', effort: 'max' });
    expect(result.agents['code']?.model).toBe('sonnet');
    expect(result.agents['code']?.effort).toBe('max');
  });

  it('clears model when model is "default"', () => {
    const mapping: AgentMappingFile = {
      version: 1,
      agents: { code: { model: 'opus', effort: 'high' } },
    };
    const result = applySetMapping(mapping, 'code', { model: 'default' });
    expect(result.agents['code']?.model).toBeUndefined();
    expect(result.agents['code']?.effort).toBe('high'); // preserved
  });

  it('clears effort when effort is "default"', () => {
    const mapping: AgentMappingFile = {
      version: 1,
      agents: { code: { model: 'opus', effort: 'high' } },
    };
    const result = applySetMapping(mapping, 'code', { effort: 'default' });
    expect(result.agents['code']?.model).toBe('opus'); // preserved
    expect(result.agents['code']?.effort).toBeUndefined();
  });

  it('clears model field and leaves an empty entry (entry removal is the TUI-save layer\'s job)', () => {
    const mapping: AgentMappingFile = {
      version: 1,
      agents: { code: { model: 'opus' } },
    };
    const result = applySetMapping(mapping, 'code', { model: 'default' });
    // model key is gone, but the entry itself remains (applySetMapping never removes empty entries)
    expect(result.agents['code']?.model).toBeUndefined();
    expect('code' in result.agents).toBe(true);
  });

  it('does not mutate the original mapping', () => {
    const original: AgentMappingFile = { version: 1, agents: { code: { model: 'opus' } } };
    applySetMapping(original, 'code', { model: 'sonnet' });
    expect(original.agents['code']?.model).toBe('opus');
  });

  it('preserves entries for other agents', () => {
    const mapping: AgentMappingFile = {
      version: 1,
      agents: {
        design: { model: 'haiku', effort: 'low' },
      },
    };
    const result = applySetMapping(mapping, 'code', { model: 'sonnet' });
    expect(result.agents['design']?.model).toBe('haiku');
    expect(result.agents['code']?.model).toBe('sonnet');
  });
});

// ---------------------------------------------------------------------------
// buildListRows
// ---------------------------------------------------------------------------

describe('buildListRows', () => {
  let installDir: string;
  let devflowDir: string;

  beforeEach(async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-agents-cmd-'));
    installDir = path.join(tmpBase, 'agents');
    devflowDir = path.join(tmpBase, 'devflow');
    await fs.mkdir(installDir, { recursive: true });
    await fs.mkdir(devflowDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(path.dirname(installDir), { recursive: true, force: true });
  });

  it('marks a mismatch and shows an unproven line without a mark', async () => {
    const rows = await buildListRows({ agentNames: ['code', 'review'], installDir, shippedDefaults: {}, proxyEnabled: true,
      providerSignIn: () => 'signed in', mapping: { version: 1, agents: {
        code: { model: 'opus', provider: 'kimi' }, review: { model: 'custom', provider: 'kimi' },
      } } });
    const output = formatListOutput(rows, true);
    expect(output).toContain('opus (mismatch)');
    expect(output).toContain('custom');
    expect(output).not.toContain('signed in');
  });

  it('shows an unproven choice as active only if the installed file holds it', async () => {
    const agents = { code: { model: 'custom', provider: 'kimi' }, review: { model: 'custom', provider: 'kimi' } };
    const mapping = { version: 1 as const, agents };
    await fs.writeFile(path.join(installDir, 'code.md'), '---\nname: Code\nmodel: custom\nprovider: kimi\n---\n');
    await fs.writeFile(path.join(installDir, 'review.md'), '---\nname: Review\nmodel: opus\n---\n');
    const rows = await buildListRows({ agentNames: ['code', 'review'], installDir, shippedDefaults: {}, proxyEnabled: true, mapping,
      providerUsable: () => true, applied: await findAppliedExternalAgents(installDir, mapping) });
    expect(rows.map(row => row.state)).toEqual(['active', 'saved-inactive']);

    const proved = await buildListRows({ agentNames: ['code', 'review'], installDir, shippedDefaults: {}, proxyEnabled: true, mapping,
      providerUsable: () => true, applied: await findAppliedExternalAgents(installDir, mapping),
      catalog: modelCatalog([modelRow('kimi', 'custom')]), relayVersion: PINNED_RELAY_VERSION });
    expect(proved.map(row => row.state)).toEqual(['active', 'saved-inactive']);
  });

  it('says that the route of each saved Cursor choice is removed', async () => {
    const agents: AgentMappingFile['agents'] = { code: { model: 'grok', provider: 'cursor' }, review: { model: 'composer' },
      git: { model: 'cursor:grok-4.5' }, test: { provider: 'cursor' }, debug: { model: 'grok', provider: 'grok' } };
    const rows = await buildListRows({ agentNames: Object.keys(agents), installDir, shippedDefaults: {}, proxyEnabled: true,
      providerSignIn: () => 'sign-in unknown', mapping: { version: 1, agents } });
    const output = stripAnsi(formatListOutput(rows, true));
    for (const model of ['grok', 'composer', 'cursor:grok-4.5', 'default']) expect(output).toContain(`${model} (route removed)`);
    expect(output.match(/route removed/g)).toHaveLength(4);
    expect(output).not.toMatch(/mismatch|sign-in unknown/);
  });

  it('shows the chosen provider and local model name, with sign-in on the saved route', async () => {
    const catalog = modelCatalog([
      modelRow('kimi', 'carbon', { resolvedId: 'kimi-carbon' }),
      modelRow('devin', 'carbon', { bareName: null, modelLine: 'devin:carbon', resolvedId: 'kimi-carbon' }),
    ]);
    const rows = await buildListRows({ agentNames: ['code', 'review', 'git'], installDir, shippedDefaults: {}, proxyEnabled: true,
      catalog, relayVersion: doctor.PINNED_RELAY_VERSION, providerSignIn: provider => provider === 'devin' ? 'signed out' : 'signed in',
      mapping: { version: 1, agents: {
        code: { model: 'devin:carbon', provider: 'devin' }, review: { model: 'carbon', provider: 'kimi' }, git: { model: 'opus' },
      } } });
    const output = stripAnsi(formatListOutput(rows, true));
    expect(output).toMatch(/^AGENT\s+DEFAULT\s+PROVIDER\s+MODEL\s+EFFORT\s+STATE$/m);
    expect(output).toMatch(/^code\s+unknown\s+Devin\s+carbon \(signed out\)/m);
    expect(output).toMatch(/^review\s+unknown\s+Kimi\s+carbon \(signed in\)/m);
    expect(output).toMatch(/^git\s+unknown\s+Claude\s+opus\s+default/m);
  });

  it('still lists a saved Gemini pair', async () => {
    const rows = await buildListRows({ agentNames: ['review'], installDir, shippedDefaults: {}, proxyEnabled: true,
      mapping: { version: 1, agents: { review: { model: 'carbon', provider: 'gemini' } } } });
    expect(stripAnsi(formatListOutput(rows, true))).toMatch(/^review\s+unknown\s+Gemini\s+carbon \(mismatch\)/m);
  });

  it('returns a row for each agent name', async () => {
    const agentNames = ['code', 'design', 'git'];
    const mapping: AgentMappingFile = { version: 1, agents: {} };
    const shippedDefaults = {
      coder: { model: 'sonnet' },
      designer: { model: 'opus' },
      git: { model: 'haiku' },
    };
    const rows = await buildListRows({
      agentNames,
      mapping,
      installDir,
      shippedDefaults,
      proxyEnabled: false,
    });
    expect(rows).toHaveLength(3);
    expect(rows.map(r => r.name)).toEqual(agentNames);
  });

  it('marks state as "not installed" when agent file is absent', async () => {
    const rows = await buildListRows({
      agentNames: ['code'],
      mapping: { version: 1, agents: {} },
      installDir,
      shippedDefaults: { code: { model: 'sonnet' } },
      proxyEnabled: false,
    });
    expect(rows[0].state).toBe('not-installed');
  });

  it('marks state as "active" when agent file is present and proxy is on', async () => {
    await fs.writeFile(path.join(installDir, 'code.md'), 'dummy', 'utf-8');
    const rows = await buildListRows({
      agentNames: ['code'],
      mapping: { version: 1, agents: {} },
      installDir,
      shippedDefaults: { code: { model: 'sonnet' } },
      proxyEnabled: true,
    });
    expect(rows[0].state).toBe('active');
  });

  it('marks state as "saved-inactive" when agent has GPT model + proxy off', async () => {
    await fs.writeFile(path.join(installDir, 'code.md'), 'dummy', 'utf-8');
    const rows = await buildListRows({
      agentNames: ['code'],
      mapping: { version: 1, agents: { code: { model: 'gpt-5.5' } } },
      installDir,
      shippedDefaults: { code: { model: 'sonnet' } },
      proxyEnabled: false,
    });
    expect(rows[0].state).toBe('saved-inactive');
  });

  it('shows configured model from mapping', async () => {
    const rows = await buildListRows({
      agentNames: ['code'],
      mapping: { version: 1, agents: { code: { model: 'opus' } } },
      installDir,
      shippedDefaults: { code: { model: 'sonnet' } },
      proxyEnabled: false,
    });
    expect(rows[0].configured).toBe('opus');
  });

  it('shows "default" when agent has no mapping entry', async () => {
    const rows = await buildListRows({
      agentNames: ['code'],
      mapping: { version: 1, agents: {} },
      installDir,
      shippedDefaults: { code: { model: 'sonnet' } },
      proxyEnabled: false,
    });
    expect(rows[0].configured).toBe('default');
  });

  it('shows configured effort from mapping', async () => {
    const rows = await buildListRows({
      agentNames: ['code'],
      mapping: { version: 1, agents: { code: { effort: 'high' } } },
      installDir,
      shippedDefaults: { code: { model: 'sonnet' } },
      proxyEnabled: false,
    });
    expect(rows[0].effort).toBe('high');
  });

  it('shows "default" effort when not configured', async () => {
    const rows = await buildListRows({
      agentNames: ['code'],
      mapping: { version: 1, agents: {} },
      installDir,
      shippedDefaults: { code: { model: 'sonnet' } },
      proxyEnabled: false,
    });
    expect(rows[0].effort).toBe('default');
  });

  it('includes default model from shippedDefaults', async () => {
    const rows = await buildListRows({
      agentNames: ['code'],
      mapping: { version: 1, agents: {} },
      installDir,
      shippedDefaults: { code: { model: 'sonnet' } },
      proxyEnabled: false,
    });
    expect(rows[0].defaultModel).toBe('sonnet');
  });
});

// ---------------------------------------------------------------------------
// selectCatalog — proxy-off catalog source wiring
// ---------------------------------------------------------------------------

describe('agents TUI saves and provider view', () => {
  const devflowDir = () => path.join(os.homedir(), '.devflow');
  const agentFile = () => path.join(os.homedir(), '.claude', 'agents', 'devflow', 'code.md');
  const mappingFile = () => path.join(devflowDir(), 'agent-models.json');
  const routingFile = () => path.join(devflowDir(), 'proxy-routing.json');
  const proxyFile = () => path.join(devflowDir(), 'proxy.json');
  const routing = '{"providers":{"kimi":{},"gemini":{},"zai":{}},"authFallbacks":{"kimi-test":"sonnet"}}\n';
  const catalog: ExternalModelCatalog = modelCatalog([modelRow('kimi', 'kimi-test'), modelRow('zai', 'auto', { bareName: null, modelLine: 'zai:auto' })]);
  const writeMapping = (code: string, review: string) => fs.writeFile(mappingFile(), JSON.stringify({
    version: 1, agents: { code: { model: code }, review: { model: review } },
  }));
  const signIn = (state: 'signed_in' | 'signed_out' | 'unknown', expiresAt: string | null = null) => fs.writeFile(path.join(devflowDir(), 'proxy-provider-state.json'), JSON.stringify({
    schema: 1, relayCapable: true, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
    providers: [{ id: 'kimi', state, active: true, expiresAt, renewable: false }],
  }), { mode: 0o600 });

  const relayFields = { pid: 123, nonce: 'a'.repeat(32) };

  function runningRelay(version: string, hasIdentity = true): relayIdentity.RelayProbe {
    return { ok: true, value: {
      version, relayClass: relayIdentity.classifyRelayVersion(version, hasIdentity, '0.15.0'),
      ...(hasIdentity ? relayFields : {}),
    } };
  }

  async function runTui(
    edit: (state: AgentsViewState) => Promise<terminal.TuiResult>,
    discover: () => Promise<ExternalModelCatalog> = async () => catalog,
  ) {
    const streams = [process.stdin, process.stdout];
    const tty = streams.map(stream => stream.isTTY);
    const chunks: string[] = [];
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { chunks.push(String(chunk)); return true; });
    if (!vi.isMockFunction(doctor.readDoctorView)) vi.spyOn(doctor, 'readDoctorView').mockResolvedValue({ ok: false, error: 'spawn-failed' });
    vi.spyOn(terminal, 'runAgentsTui').mockImplementation(edit);
    vi.spyOn(modelDiscovery, 'discoverExternalModels').mockImplementation(discover);
    try {
      streams.forEach(stream => Object.defineProperty(stream, 'isTTY', { value: true, configurable: true }));
      await agentsCommand.parseAsync([], { from: 'user' });
      return { exitCode: process.exitCode, out: stripAnsi(chunks.join('')) };
    } finally {
      process.exitCode = undefined;
      streams.forEach((stream, i) => Object.defineProperty(stream, 'isTTY', { value: tty[i], configurable: true }));
      output.mockRestore();
      vi.restoreAllMocks();
    }
  }

  beforeEach(async () => {
    await fs.rm(path.join(devflowDir(), '.proxy-notice-seen'), { recursive: true, force: true });
    await fs.mkdir(devflowDir(), { recursive: true });
    await fs.mkdir(path.dirname(agentFile()), { recursive: true });
    await fs.writeFile(agentFile(), '---\nname: Code\nmodel: sonnet\n---\n');
    await fs.writeFile(proxyFile(), '{"enabled":true,"port":49123}\n');
    await fs.writeFile(routingFile(), routing);
    await writeMapping('sonnet', 'opus');
    vi.spyOn(doctor, 'readDoctorView').mockResolvedValue({ ok: false, error: 'spawn-failed' });
    vi.spyOn(relayIdentity, 'verifyRelayIdentity').mockResolvedValue(runningRelay(doctor.PINNED_RELAY_VERSION));
  });

  it.each([['grok', 'grok', ['right']], ['codex', 'sol', ['right']], ['devin', 'devin:opus', ['right', 'tab', 'right']]] as const)(
    'saves the picker pair %s / %s in both stores', async (provider, model, keys) => {
      await fs.writeFile(routingFile(), '{"providers":{"grok":{},"devin":{}}}');
      const models = modelCatalog([modelRow('grok', 'grok'), modelRow('codex', 'sol'),
        modelRow('devin', 'swe', { bareName: null, modelLine: 'devin:swe' }),
        modelRow('devin', 'opus', { bareName: null, modelLine: 'devin:opus' })]);
      await fs.writeFile(path.join(devflowDir(), PROVIDER_STATE_FILE), JSON.stringify({
        schema: 1, relayCapable: true, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
        providers: [{ id: provider, state: provider === 'grok' ? 'installed' : 'signed_in', active: true, expiresAt: null, renewable: false }],
      }), { mode: 0o600 });
      vi.spyOn(modelDiscovery, 'getExternalModelsCached').mockReturnValue(models);
      const result = await runTui(async state => {
        const cursor = state.rows.findIndex(row => row.name === 'code');
        return { action: 'save', state: keys.reduce<AgentsViewState>((current, key) => reduce(current, key).state,
          { ...state, cursor, activeField: 'provider' }) };
      }, async () => models);
      expect(result.exitCode, result.out).toBeUndefined();
      expect(JSON.parse(await fs.readFile(mappingFile(), 'utf8')).agents.code).toEqual({ model, provider });
      expect(await fs.readFile(agentFile(), 'utf8')).toContain(`model: ${model}\nprovider: ${provider}\n`);
    });

  it('uses the same catalog pair for picker, set, list, status and fallback validation', async () => {
    const catalog = modelCatalog([modelRow('codex', 'sol'), modelRow('codex', 'retired', { retired: true })]);
    const pair = { model: 'sol', provider: 'codex' } as const;
    const enabled = new Set(['codex'] as const);
    expect(buildPickerAxes(catalog, enabled).models.get('codex')).toEqual(['sol']);
    expect(validateSetArgs({ model: 'codex:sol' }, catalog)).toMatchObject({ ok: true, value: pair });
    const rows = await buildListRows({ agentNames: ['code'], mapping: { version: 1, agents: { code: pair } },
      installDir: path.dirname(agentFile()), shippedDefaults: { code: { model: 'sonnet' } },
      proxyEnabled: true, catalog, relayVersion: doctor.PINNED_RELAY_VERSION });
    expect(rows).toMatchObject([{ name: 'code', provider: 'codex', configured: 'sol', modelName: 'sol' }]);
    expect(stripAnsi(formatExternalModelsLine(catalog, '/fixture/log', enabled))).toBe('External models: sol');
    expect(fallbackRules.validateFallbackTargets(['sol'], catalog)).toEqual({ ok: true, value: { targets: ['codex:sol'], warnings: [] } });
  });

  it('keeps the exact mapping bytes on untouched saves of both pinned models', async () => {
    const agents = { code: { model: 'cursor:cursor-grok-4.6-high', provider: 'cursor' },
      review: { model: 'gpt-6.2-astra', provider: 'codex' } };
    const bytes = Buffer.from(`${JSON.stringify({ version: 1, agents })}\n`);
    await fs.writeFile(mappingFile(), bytes);
    const catalog = modelCatalog([modelRow('codex', 'gpt-6.2-astra', { family: null, picker: false }),
      modelRow('grok', 'grok'), modelRow('codex', 'astra')]);
    const result = await runTui(async state => ({ action: 'save', state }), async () => catalog);
    expect(result.exitCode, result.out).toBeUndefined();
    expect(await fs.readFile(mappingFile())).toEqual(bytes);
  });

  it.each([false, true])('keeps concurrent edits and skips a conflicting row (conflict: %s)', async conflict => {
    const result = await runTui(async state => {
      const update = await proxyLock.withProxyUpdateLock(devflowDir(), { wait: 'none' }, () => writeMapping(conflict ? 'opus' : 'sonnet', 'haiku'));
      expect(update.ok).toBe(true);
      return { action: 'save', state: { ...state, rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: 'haiku' } : row) } };
    });

    expect(result.exitCode).toBe(conflict ? 1 : undefined);
    if (conflict) expect(result.out).toMatch(/code.*changed|conflict.*code/i);
    expect(JSON.parse(await fs.readFile(mappingFile(), 'utf-8'))).toMatchObject({
      agents: { code: { model: conflict ? 'opus' : 'haiku' }, review: { model: 'haiku' } },
    });
    expect(await fs.readFile(routingFile(), 'utf-8')).toBe(routing);
  });

  it.each([false, true])('retries a busy save with the edited rows and original snapshot (conflict: %s)', async conflict => {
    vi.spyOn(proxyLock, 'withProxyUpdateLock').mockResolvedValueOnce({ ok: false, error: 'busy' });
    const retry = vi.mocked(prompts.confirm).mockReset().mockImplementationOnce(async () => {
      await writeMapping(conflict ? 'opus' : 'sonnet', 'haiku');
      return true;
    });

    const result = await runTui(async state => ({
      action: 'save', state: { ...state, rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: 'haiku' } : row) },
    }));

    expect(retry).toHaveBeenCalledTimes(1);
    expect(result.exitCode).toBe(conflict ? 1 : undefined);
    expect(JSON.parse(await fs.readFile(mappingFile(), 'utf-8'))).toMatchObject({
      agents: { code: { model: conflict ? 'opus' : 'haiku' }, review: { model: 'haiku' } },
    });
  });

  it('reports a refused save with the lock path and code and does not offer a retry', async () => {
    const lock = path.join(devflowDir(), proxyLock.PROXY_UPDATE_LOCK_NAME);
    const failure = { ok: false, error: 'refused', path: lock, code: 'EPERM' } as const;
    vi.spyOn(proxyLock, 'withProxyUpdateLock').mockResolvedValueOnce(failure);
    const retry = vi.mocked(prompts.confirm).mockClear();
    const before = await fs.readFile(mappingFile());

    const result = await runTui(async state => ({
      action: 'save', state: { ...state, rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: 'haiku' } : row) },
    }));

    expect(result.exitCode).toBe(1);
    expect(result.out).toContain(`"${lock}" (EPERM)`);
    expect(retry).not.toHaveBeenCalled();
    expect(await fs.readFile(mappingFile())).toEqual(before);
  });

  it.each([false, true])('reports unsaved edits when the user declines or the retry stays busy (retry: %s)', async retrySave => {
    vi.spyOn(proxyLock, 'withProxyUpdateLock').mockResolvedValue({ ok: false, error: 'busy' });
    vi.mocked(prompts.confirm).mockReset().mockResolvedValueOnce(retrySave);

    const result = await runTui(async state => ({
      action: 'save', state: { ...state, rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: 'haiku' } : row) },
    }));

    expect(result.out).toContain('Edits were not saved.');
    expect(result.exitCode).toBe(retrySave ? 1 : undefined);
    expect(JSON.parse(await fs.readFile(mappingFile(), 'utf-8'))).toMatchObject({ agents: { code: { model: 'sonnet' } } });
  });

  it.each(['open', 'save'])('rechecks sign-in expiry after the %s probe', async stage => {
    const expires = Date.now() + 30_000;
    await signIn('signed_in', new Date(expires).toISOString());
    const now = vi.spyOn(Date, 'now');
    const proof = vi.mocked(relayIdentity.verifyRelayIdentity);
    proof.mockImplementation(async () => {
      if (proof.mock.calls.length === (stage === 'open' ? 1 : 2)) now.mockReturnValue(expires);
      return runningRelay(doctor.PINNED_RELAY_VERSION);
    });
    vi.spyOn(modelDiscovery, 'getExternalModelsCached').mockReturnValue(catalog);
    const offered = vi.fn();
    await runTui(async state => {
      offered(state.picker.providers.includes('kimi'));
      if (stage === 'open') return { action: 'cancel', state };
      return { action: 'save', state: { ...state, rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: 'kimi-test' } : row) } };
    });
    expect(offered).toHaveBeenCalledExactlyOnceWith(stage === 'save');
    if (stage === 'save') expect(JSON.parse(await fs.readFile(mappingFile(), 'utf8')).agents.code.model).toBe('kimi-test');
    expect(await fs.readFile(agentFile(), 'utf8')).toMatch(/^model: sonnet$/m);
  });

  it.each([true, false])('requires a capable snapshot after a failed picker check (block present: %s)', async active => {
    if (!active) await fs.writeFile(routingFile(), '{}');
    const snapshot = {
      schema: 1, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
      providers: [{ id: 'kimi', state: 'signed_in', active, expiresAt: null, renewable: false }],
    } as const;
    const cycles: string[][] = [];
    for (const capability of [{ relayCapable: true }, {}] as const) {
      const value = { ...snapshot, ...capability };
      const dir = devflowDir();
      expect(await proxyLock.withProxyUpdateLock(dir, { wait: 'none' }, handle => writeProviderState(handle, value)))
        .toEqual({ ok: true, value: { ok: true, value: undefined } });
      expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value });
      vi.spyOn(relayIdentity, 'verifyRelayIdentity').mockResolvedValue(runningRelay(doctor.PINNED_RELAY_VERSION));
      await runTui(async state => {
        cycles.push(state.picker.models.get('kimi') ?? []);
        return { action: 'cancel', state };
      });
    }
    expect(cycles).toEqual([['kimi-test'], []]);
  });

  it('does not offer or promote a model when the current relay cannot authorize it', async () => {
    await signIn('signed_in');
    const proof = vi.mocked(relayIdentity.verifyRelayIdentity);
    const lockStates: string[] = [];
    proof.mockImplementation(async () => {
      lockStates.push(proxyLock.peekProxyUpdateLock(devflowDir()));
      return runningRelay('0.14.0');
    });
    vi.spyOn(modelDiscovery, 'getExternalModelsCached').mockReturnValue(catalog);
    await runTui(async state => {
      expect(state.picker.providers).not.toContain('kimi');
      return { action: 'save', state: { ...state, rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: 'kimi-test' } : row) } };
    });
    expect(lockStates).toEqual(['free', 'busy']);
    expect(JSON.parse(await fs.readFile(mappingFile(), 'utf8')).agents.code.model).toBe('kimi-test');
    expect(await fs.readFile(agentFile(), 'utf8')).toMatch(/^model: sonnet$/m);
  });

  it('uses one locked listener proof for the same multi-agent authority as refresh', async () => {
    const seeds = [['code', 'sonnet', 'kimi-test'], ['review', 'opus', 'kimi-test'], ['plan', 'sonnet', 'zai:fixture']] as const;
    const shipped = path.join(devflowDir(), 'shipped');
    await fs.mkdir(shipped);
    const files = seeds.map(([name]) => path.join(path.dirname(agentFile()), `${name}.md`));
    const texts = seeds.map(([name, model]) => `---\nname: ${name}\nmodel: ${model}\n---\n`);
    await Promise.all(seeds.map(([name], i) => fs.writeFile(path.join(shipped, `${name}.md`), texts[i])));
    const resetAgents = () => Promise.all(files.map((file, i) => fs.writeFile(file, texts[i])));
    const readModels = () => Promise.all(files.map(async file => /^model: (.+)$/m.exec(await fs.readFile(file, 'utf8'))?.[1]));
    await resetAgents();
    await fs.writeFile(mappingFile(), JSON.stringify({ version: 1,
      agents: Object.fromEntries(seeds.map(([name, , model]) => [name, { model }])) }));
    const report = parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: doctor.PINNED_RELAY_VERSION, providers: [
      { id: 'kimi', state: 'signed_in', expiresAt: null, renewable: false },
      { id: 'zai', state: 'unknown', expiresAt: null, renewable: false },
    ] })), 0);
    const proof = vi.mocked(relayIdentity.verifyRelayIdentity);
    proof.mockResolvedValue(runningRelay(doctor.PINNED_RELAY_VERSION));
    const runtime = vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true,
      value: { binPath: '/fixture', version: doctor.PINNED_RELAY_VERSION, npxWarning: false } });
    const claudeDir = path.join(os.homedir(), '.claude');
    expect(await refreshProviderState(devflowDir(), { claudeDir }, { agentSourceDirs: [shipped],
      resolveBin: runtime, verifyIdentity: proof, runDoctor: async () => report, readCatalog: () => catalog })).toBe('ok');
    const refreshed = await readModels();
    expect(refreshed).toEqual(['kimi-test', 'kimi-test', 'sonnet']);

    await resetAgents();
    vi.spyOn(modelDiscovery, 'getExternalModelsCached').mockReturnValue(catalog);
    const lockStates: string[] = [];
    proof.mockImplementation(async () => {
      lockStates.push(proxyLock.peekProxyUpdateLock(devflowDir()));
      return runningRelay(doctor.PINNED_RELAY_VERSION);
    });
    const result = await runTui(async state => ({ action: 'save', state }));

    expect(result.exitCode).toBeUndefined();
    expect(lockStates).toEqual(['free', 'busy']);
    expect(await readModels()).toEqual(refreshed);
  });

  it('does not propose a new fallback target on save with an identity-only listener', async () => {
    await signIn('signed_in');
    vi.mocked(relayIdentity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.14.0'));
    const source = 'devflow-sonnet-4-5-8893995c';
    const retired = { primary: 'anthropic', claudeModel: 'claude-sonnet-4-5', fallbacks: [{ target: 'codex:sol' }], enabled: false };
    const base = JSON.stringify({ providers: { kimi: {} }, modelRedirects: { [source]: retired } });
    await fs.writeFile(routingFile(), base);
    await fs.writeFile(mappingFile(), JSON.stringify({ version: 1, agents: { code: { model: 'sonnet', fallback: ['kimi-test'] } } }));
    vi.spyOn(modelDiscovery, 'getExternalModelsCached').mockReturnValue(catalog);
    vi.spyOn(modelDiscovery, 'getClaudeModelsCached').mockReturnValue({ known: true, source: 'cache',
      ids: new Set(['claude-sonnet-4-5', 'claude-opus-4-5']),
      aliasToId: new Map([['sonnet', 'claude-sonnet-4-5'], ['opus', 'claude-opus-4-5']]),
    });
    vi.spyOn(proxyState, 'recordTrustedEntries').mockReturnValue({ nodePath: null, cliPath: null });
    const plan = vi.fn(fallbackRules.deriveFallbackRules);
    vi.spyOn(fallbackRules, 'deriveFallbackRules').mockImplementation(plan);

    const result = await runTui(async state => ({ action: 'save', state: { ...state,
      rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: 'opus' } : row),
    } }));

    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(await fs.readFile(mappingFile(), 'utf8')).agents.code).toEqual({ model: 'opus', fallback: ['kimi-test'] });
    expect(plan).toHaveReturnedWith(expect.objectContaining({
      rules: { [source]: retired }, agentSources: new Map(), dropped: new Map([['code', 'Kimi is not active for fallback.']]),
    }));
    expect(await fs.readFile(routingFile(), 'utf8')).toBe(base);
  });

  it('uses the disabled proxy flag on save even when the picker could offer an external model', async () => {
    await signIn('signed_in');
    const result = await runTui(async state => {
      expect(state.picker.providers).toContain('kimi');
      await fs.writeFile(proxyFile(), '{"enabled":false}\n');
      return { action: 'save', state: { ...state, rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: 'kimi-test' } : row) } };
    });

    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(await fs.readFile(mappingFile(), 'utf-8'))).toMatchObject({ agents: { code: { model: 'kimi-test' } } });
    expect(await fs.readFile(agentFile(), 'utf-8')).toMatch(/^model: sonnet$/m);
  });

  it.each(['kimi-test', 'opus', 'default'])('updates the fallback fields on a TUI model edit to %s', async model => {
    await signIn('signed_in');
    const savedFallback = { fallback: ['k-test'], triggers: ['limit', 'overload'] };
    const untouched = { model: 'opus', ...savedFallback };
    await fs.writeFile(mappingFile(), JSON.stringify({ version: 1, agents: { code: { model: 'sonnet', ...savedFallback }, review: untouched } }));
    const result = await runTui(async state => ({ action: 'save', state: { ...state,
      rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: model } : row) },
    }));
    const newCode = model === 'kimi-test' ? { model } : { ...(model === 'default' ? {} : { model }), ...savedFallback };
    expect(result.exitCode).toBeUndefined();
    expect(result.out.includes('Cleared the fallback for code.')).toBe(model === 'kimi-test');
    expect(JSON.parse(await fs.readFile(mappingFile(), 'utf8'))).toEqual({ version: 1, agents: { code: newCode, review: untouched } });
    expect(await fs.readFile(routingFile(), 'utf8')).toBe(routing);
  });

  it.each([false, true])('launches one refresh after a TUI save only if the proxy is on (%s)', async enabled => {
    await signIn('signed_in');
    await fs.writeFile(mappingFile(), JSON.stringify({ version: 1, agents: { code: { model: 'sonnet', fallback: ['sol'] } } }));
    const cliPath = path.resolve('dist/cli.js');
    vi.spyOn(proxyState, 'recordTrustedEntries').mockReturnValue({ nodePath: process.execPath, cliPath });
    const requests: unknown[][] = [];
    const claimsAtLaunch: boolean[] = [];
    const outputAtLaunch: string[] = [];
    vi.spyOn(sessionStart, 'launchProviderRefresh').mockImplementation((cli, cwd, claudeDir, ifStale) => {
      requests.push([cli, cwd, claudeDir, ifStale, proxyLock.peekProxyUpdateLock(cwd)]);
      claimsAtLaunch.push(existsSync(path.join(cwd, '.proxy-notice-seen', 'codex-pictures-v1')));
      outputAtLaunch.push(stripAnsi(vi.mocked(process.stdout.write).mock.calls.map(([chunk]) => String(chunk)).join('')));
    });
    const result = await runTui(async state => {
      if (!enabled) await fs.writeFile(proxyFile(), '{"enabled":false}');
      return { action: 'save', state: { ...state,
        rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: 'kimi-test' } : row) },
      };
    });
    expect(result.exitCode).toBeUndefined();
    expect(requests).toEqual(enabled ? [[cliPath, devflowDir(), path.join(os.homedir(), '.claude'), false, 'free']] : []);
    expect(claimsAtLaunch).toEqual(enabled ? [true] : []);
    const pictureNotice = 'External model routing now sends pictures';
    expect(outputAtLaunch).toEqual(enabled ? [expect.stringContaining(pictureNotice)] : []);
    expect(result.out.includes(pictureNotice)).toBe(enabled);
    expect(existsSync(path.join(devflowDir(), '.proxy-notice-seen'))).toBe(enabled);
  });

  it.each([false, true])('keeps the save and shows the picture notice when no refresh starts (trusted CLI: %s)', async trusted => {
    await signIn('signed_in');
    await fs.writeFile(mappingFile(), JSON.stringify({ version: 1, agents: { code: { model: 'sonnet', fallback: ['sol'] } } }));
    const entries = trusted ? { nodePath: process.execPath, cliPath: path.resolve('dist/cli.js') } : { nodePath: null, cliPath: null };
    vi.spyOn(proxyState, 'recordTrustedEntries').mockReturnValue(entries);
    const attempt = vi.fn(() => { throw new Error('spawn failed'); });
    vi.spyOn(sessionStart, 'launchProviderRefresh').mockImplementation(attempt);

    const result = await runTui(async state => ({ action: 'save', state: { ...state,
      rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: 'kimi-test' } : row),
    } }));

    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(await fs.readFile(mappingFile(), 'utf8')).agents.code).toEqual({ model: 'kimi-test' });
    expect(result.out).toContain('External model routing now sends pictures');
    expect(result.out).not.toContain('Devflow requested a background refresh');
    expect(attempt).toHaveBeenCalledTimes(trusted ? 1 : 0);
  });

  it('skips a TUI row if only its fallback changed after the editor opened', async () => {
    const latest = { version: 1, agents: { code: { model: 'sonnet', fallback: ['sol'] }, review: { model: 'opus' } } };
    const result = await runTui(async state => {
      await fs.writeFile(mappingFile(), JSON.stringify(latest));
      return { action: 'save', state: { ...state,
        rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: 'haiku' } : row) } };
    });
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(await fs.readFile(mappingFile(), 'utf8'))).toEqual(latest);
  });

  it.each(['--list', 'picker'])('shows one partial-refresh warning on %s until recovery', async surface => {
    const stateFile = path.join(devflowDir(), 'proxy-provider-state.json');
    await signIn('signed_in');
    const recovered = await fs.readFile(stateFile, 'utf8');
    await fs.writeFile(stateFile, JSON.stringify({ ...JSON.parse(recovered), ruleChangesSkipped: true }));
    const warningLines = (text: string) => stripAnsi(text).split('\n').map(line => line.trim()).filter(line => line.includes('skipped fallback'));
    const show = async () => {
      if (surface === '--list') {
        const chunks: string[] = [];
        const output = vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { chunks.push(String(chunk)); return true; });
        try {
          await agentsCommand.parseAsync(['--list'], { from: 'user' });
          return warningLines(chunks.join(''));
        } finally {
          agentsCommand.setOptionValue('list', undefined);
          output.mockRestore();
        }
      }
      const run = terminal.runAgentsTui;
      const stdin = new PassThrough();
      const stdout = Object.assign(new PassThrough(), { rows: 24, columns: 80 });
      const chunks: string[] = [];
      stdout.on('data', chunk => chunks.push(String(chunk)));
      stdout.once('data', () => setImmediate(() => stdin.emit('keypress', '\x1b', { name: 'escape' })));
      await runTui(state => run(state, { stdin, stdout }));
      return warningLines(chunks.join(''));
    };

    expect(await show()).toEqual(['Warning: Devflow skipped fallback rules. Affected agents stay on Claude.']);
    await fs.writeFile(stateFile, recovered);
    expect(await show()).toEqual([]);
  });

  const restartLine = 'Restart external model routing: devflow proxy --disable, then devflow proxy --enable.';

  it.each([
    ['absent', '{ "port": 49123 }\n'],
    ['existing', '{ "port": 49123, "providers": { "kimi": { "custom": true } } }\n'],
  ] as const)('saves a Kimi model without hot changes or promotion on a 0.14 listener (%s block)', async (block, base) => {
    const dir = devflowDir();
    const model = 'kimi:fixture';
    const installed = '---\nname: Code\nmodel: sonnet\neffort: high\n---\n';
    await fs.writeFile(agentFile(), installed);
    await fs.writeFile(routingFile(), base);
    await fs.writeFile(mappingFile(), JSON.stringify({ version: 1, agents: { code: { model: 'sonnet', effort: 'high' } } }));
    const kimi = { id: 'kimi', state: 'signed_in', expiresAt: null, renewable: false } as const;
    const snapshot = { schema: 1, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null, notice: null,
      relayCapable: true, providers: [{ ...kimi, active: block === 'existing' }] } as const;
    expect(await proxyLock.withProxyUpdateLock(dir, { wait: 'none' }, handle => writeProviderState(handle, snapshot)))
      .toEqual({ ok: true, value: { ok: true, value: undefined } });
    expect(readProviderState(dir)).toEqual({ kind: 'valid', value: snapshot });

    const listener = runningRelay('0.14.0');
    const runtime = { ok: true, value: { binPath: '/fixture', npxWarning: false, version: '0.15.0' } } as const;
    vi.mocked(relayIdentity.verifyRelayIdentity).mockResolvedValue(listener);
    vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue(runtime);
    vi.spyOn(modelDiscovery, 'getExternalModelsCached').mockReturnValue(catalog);
    vi.spyOn(proxyState, 'recordTrustedEntries').mockReturnValue({ nodePath: process.execPath, cliPath: '/fixture/cli.js' });
    const report = parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: '0.15.0', providers: [kimi] })), 0);
    const launch = vi.spyOn(sessionStart, 'launchProviderRefresh').mockImplementation(() => {});

    const hints: string[] = [];
    const result = await runTui(async state => {
      hints.push(...state.providerHint);
      return { action: 'save', state: { ...state,
        rows: state.rows.map(row => row.name === 'code' ? { ...row, configuredModel: model } : row),
      } };
    });

    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(await fs.readFile(mappingFile(), 'utf8')).agents.code.model).toBe(model);
    const savedRouting = await fs.readFile(routingFile(), 'utf8');
    const savedAgent = await fs.readFile(agentFile(), 'utf8');
    expect(launch).toHaveBeenCalledTimes(block === 'absent' ? 1 : 0);
    // Run the refresh in this process, including the later session check for an existing block.
    expect(await refreshProviderState(dir, { claudeDir: path.join(os.homedir(), '.claude') }, {
      resolveBin: async () => runtime, verifyIdentity: async () => listener,
      runDoctor: async () => report, readCatalog: () => catalog,
    })).toBe('ok');
    expect.soft([savedRouting, await fs.readFile(routingFile(), 'utf8')], 'routing bytes').toEqual([base, base]);
    expect.soft([savedAgent, await fs.readFile(agentFile(), 'utf8')], 'agent bytes').toEqual([installed, installed]);
    expect.soft([...hints, ...result.out.split('\n')].filter(line => line.includes('Restart external model routing:')))
      .toEqual([restartLine]);
  });

  it.each([
    ['0.13.0', false, '0.14.0', true],
    ['0.14.0', false, '0.15.0', true],
    ['0.14.0', true, '0.14.0', true],
    ['0.15.0', false, '0.15.0', true],
    ['0.15.0', true, '0.14.0', false],
    ['0.15.0', true, '0.15.0', false],
    ['0.16.0', true, '0.15.0', false],
  ] as const)('uses one proof for picker skew (%s, has identity: %s, installed: %s)', async (version, hasIdentity, installed, hint) => {
    const proof = vi.mocked(relayIdentity.verifyRelayIdentity);
    proof.mockResolvedValue(runningRelay(version, hasIdentity));
    vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true, value: { binPath: '/fixture', npxWarning: false, version: installed } });
    await fs.writeFile(proxyFile(), JSON.stringify({ enabled: true, port: 49123, binPath: '/fixture' }));
    const seen = vi.fn();
    await runTui(async state => {
      seen(state.providerHint.filter(line => line.includes('Restart external model routing')));
      return { action: 'cancel', state };
    });
    expect(proof).toHaveBeenCalledOnce();
    expect(seen).toHaveBeenCalledExactlyOnceWith(hint ? [restartLine] : []);
  });

  it.each(['busy update lock', 'no reservation access', 'free'] as const)(
    'shows one picker restart line only if handover cannot start (%s)', async condition => {
      vi.mocked(relayIdentity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.15.0'));
      vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true,
        value: { binPath: '/fixture', npxWarning: false, version: '0.16.0' } });
      await fs.writeFile(proxyFile(), JSON.stringify({
        enabled: true, port: 49123, binPath: '/fixture', configPath: routingFile(),
      }));
      const before = (await fs.readdir(devflowDir())).sort();
      const seen = vi.fn();
      const open = () => runTui(async state => {
        seen(state.providerHint.filter(line => line.startsWith('Restart external model routing')));
        return { action: 'cancel', state };
      });
      if (condition === 'no reservation access') await fs.chmod(devflowDir(), 0o500);
      try {
        if (condition === 'busy update lock') {
          const result = await proxyLock.withProxyUpdateLock(devflowDir(), { wait: 'none' }, open);
          expect(result.ok).toBe(true);
        } else await open();
        expect(seen).toHaveBeenCalledExactlyOnceWith(condition === 'free' ? [] : [restartLine]);
        expect((await fs.readdir(devflowDir())).sort()).toEqual(before);
      } finally {
        if (condition === 'no reservation access') await fs.chmod(devflowDir(), 0o700);
      }
    });

  describe('cold swap lines in the picker', () => {
    const waits = 'The relay update waits for an idle moment.';
    const pickerLines = async () => {
      const seen = vi.fn();
      await runTui(async state => {
        seen(state.providerHint.filter(line => line.startsWith('The relay update') || line.startsWith('Restart external model routing')));
        return { action: 'cancel', state };
      });
      return seen.mock.calls.flat(2);
    };
    const prepare = async (record?: object) => {
      vi.mocked(relayIdentity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.14.9'));
      vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true,
        value: { binPath: '/fixture', npxWarning: false, version: doctor.PINNED_RELAY_VERSION } });
      await fs.writeFile(proxyFile(), JSON.stringify({
        enabled: true, port: 49123, binPath: '/fixture', configPath: path.join(devflowDir(), 'proxy-routing.json'),
      }));
      if (record !== undefined) {
        const file = path.join(devflowDir(), RELAY_UPGRADE_FILE);
        onTestFinished(() => fs.rm(file, { force: true }));
        await fs.writeFile(file, JSON.stringify(record), { mode: 0o600 });
      }
    };
    const pair = { running: '0.14.9', installed: doctor.PINNED_RELAY_VERSION };
    const heldPickerHints = async () => {
      const seen = vi.fn<(hints: readonly string[]) => void>();
      const result = await runTui(async state => {
        seen(state.providerHint);
        return { action: 'cancel', state };
      }, async () => modelCatalog([modelRow('codex', 'sol')]));
      expect(result.exitCode, result.out).toBeUndefined();
      expect(seen).toHaveBeenCalledOnce();
      return seen.mock.calls[0]?.[0] ?? [];
    };

    it('shows the held notice in separate parts while the update waits', async () => {
      await prepare({ pair, state: 'waiting', at: Date.now() - 1_000 });
      await writeMapping('kimi-test', 'opus');
      vi.spyOn(modelDiscovery, 'getExternalModelsCached').mockReturnValue(catalog);
      const providers = ['codex', 'kimi', 'gemini', 'zai'].map(id => ({ id, state: 'signed_in', expiresAt: null, renewable: false }));
      vi.mocked(doctor.readDoctorView).mockResolvedValue(parseDoctorJson(Buffer.from(JSON.stringify({
        schema: 1, version: pair.installed, providers,
      })), 0));

      expect(await heldPickerHints()).toEqual([
        `External agents held: 1 (relay ${pair.running}; need ${doctor.PINNED_RELAY_VERSION} or newer).`,
        'This step affects all Claude Code sessions on this computer.',
        'Replies in progress stop.',
        'New requests fail until the second command succeeds.',
        'If devflow did not start the relay, stop it first.',
        restartLine,
      ]);
    });

    it('does not count an agent of a provider that the routing config turns off', async () => {
      await prepare({ pair, state: 'waiting', at: Date.now() - 1_000 });
      await fs.writeFile(path.join(devflowDir(), 'agent-models.json'), JSON.stringify({ version: 1, agents: {
        code: { model: 'devin:swe' }, review: { model: 'kimi:k2' }, git: { model: 'devin:swe' },
      } }));
      const config = path.join(devflowDir(), 'proxy-routing.json');
      onTestFinished(() => fs.rm(config, { force: true }));
      await fs.writeFile(config, '{"providers":{"devin":{"enabled":false}}}');
      vi.spyOn(modelDiscovery, 'getExternalModelsCached').mockReturnValue(catalog);

      expect((await heldPickerHints())[0]).toBe(
        `External agents held: 1 (relay ${pair.running}; need ${doctor.PINNED_RELAY_VERSION} or newer).`);
    });

    it('keeps the held notice in the picker when handover would use another routing config', async () => {
      vi.mocked(relayIdentity.verifyRelayIdentity).mockResolvedValue({
        ok: true, value: { ...relayFields, version: '0.15.0', relayClass: 'identity' },
      });
      vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true,
        value: { binPath: '/fixture', npxWarning: false, version: doctor.PINNED_RELAY_VERSION } });
      await fs.writeFile(proxyFile(), JSON.stringify({
        enabled: true, port: 49123, binPath: '/fixture', configPath: path.join(devflowDir(), 'other-routing.json'),
      }));
      await writeMapping('kimi-test', 'opus');
      vi.spyOn(modelDiscovery, 'getExternalModelsCached').mockReturnValue(catalog);

      expect((await heldPickerHints()).slice(0, 6)).toEqual([
        `External agents held: 1 (relay 0.15.0; need ${doctor.PINNED_RELAY_VERSION} or newer).`,
        'This step affects all Claude Code sessions on this computer.',
        'Replies in progress stop.',
        'New requests fail until the second command succeeds.',
        'If devflow did not start the relay, stop it first.',
        restartLine,
      ]);
    });

    it.each([undefined, 'invalid', '0.14.0'])('shows only the held count when the installed version is %s', async version => {
      await prepare();
      vi.mocked(proxyState.resolveProxyBin).mockResolvedValue(version === undefined
        ? { ok: false, error: 'not found' }
        : { ok: true, value: { binPath: '/fixture', npxWarning: false, version } });
      const agents = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`agent-${i}`, { model: 'sol', provider: 'codex' }]));
      await fs.writeFile(mappingFile(), JSON.stringify({ version: 1, agents }));

      const hints = await heldPickerHints();
      expect(hints[0]).toBe(`External agents held: 999 or more (relay ${pair.running}; need ${doctor.PINNED_RELAY_VERSION} or newer).`);
      expect(hints.join('\n')).not.toMatch(/devflow proxy --(?:enable|disable)/);
    });

    it('uses fixed words for an invalid live version in the held notice', async () => {
      await prepare();
      await fs.writeFile(mappingFile(), JSON.stringify({ version: 1, agents: { code: { model: 'sol', provider: 'codex' } } }));
      const version = `0.14.9${String.fromCharCode(27)}[31m`;
      vi.mocked(relayIdentity.verifyRelayIdentity).mockResolvedValue(runningRelay(version));

      const hints = await heldPickerHints();
      expect(hints[0]).toBe(`External agents held: 1 (older relay; need ${doctor.PINNED_RELAY_VERSION} or newer).`);
      expect(hints.join('\n')).not.toContain(version);
    });

    it('shows the waiting line for an old relay with no attempt, never the manual restart line', async () => {
      await prepare();
      expect(await pickerLines()).toEqual([waits]);
    });

    it.each(['waiting', 'busy'])('shows the waiting line while the record says %s', async state => {
      await prepare({ pair, state, at: Date.now() - 1_000 });
      expect(await pickerLines()).toEqual([waits]);
    });

    it('shows the failed line with its reason', async () => {
      await prepare({ pair, state: 'failed', at: Date.now() - 1_000, reason: 'start-failed' });
      expect(await pickerLines()).toEqual(['The relay update failed: the new relay did not start. Run devflow proxy --status.']);
    });
  });

  it.each([true, false])('runs no handover child after a failed reservation (failure record saved: %s)', async saved => {
    const dir = devflowDir();
    const record = path.join(dir, RELAY_UPGRADE_FILE);
    const pidFile = path.join(dir, 'proxy.pid');
    onTestFinished(async () => {
      await fs.rm(record, { force: true });
      await fs.rm(pidFile, { force: true });
    });
    const old = { version: '0.15.0', ...relayFields };
    const target = { version: '0.16.0', binPath: '/fixture', configPath: routingFile(), port: 49123 };
    const identify = vi.mocked(relayIdentity.verifyRelayIdentity).mockResolvedValue(runningRelay(old.version));
    vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true, value: { ...target, npxWarning: false } });
    await fs.writeFile(proxyFile(), JSON.stringify({ enabled: true, ...target }));
    await fs.writeFile(pidFile, String(old.pid), { mode: 0o600 });
    const runRestart = vi.fn(async () => ({ code: 0, stdout: '' }));
    const writeFile = vi.fn(writeFileAtomicExclusive).mockResolvedValueOnce(false);
    if (!saved) writeFile.mockResolvedValue(false);
    const outcome = await proxyLock.withProxyUpdateLock(dir, { wait: 'none' }, handle =>
      proxyLock.withProxySpawnLock(handle, stillHeld => restartOwnedRelay(dir, target, old, stillHeld, {
        identify, listeningPid: async () => old.pid, readFile: readOwnFileSync, writeFile, runRestart,
        now: Date.now, sleep: async () => {}, log: async () => {},
      })));
    expect(outcome).toEqual({ ok: true, value: { ok: true, value: 'failed' } });
    expect(runRestart).not.toHaveBeenCalled();
    if (saved) expect(JSON.parse(await fs.readFile(record, 'utf8'))).toMatchObject({ state: 'failed' });
    else await expect(fs.stat(record)).rejects.toHaveProperty('code', 'ENOENT');

    await signIn('signed_in');
    // The picture notice was shown before, so only the restart line can print.
    await fs.mkdir(path.join(dir, '.proxy-notice-seen', 'codex-pictures-v1'), { recursive: true, mode: 0o700 });
    const print = vi.fn();
    const spawnRefresh = vi.fn(() => ({ once: vi.fn(), unref: vi.fn() }));
    expect(await sessionStart.runSessionStart({ devflowDir: dir, print, spawnRefresh })).toBe(0);
    expect(spawnRefresh).toHaveBeenCalledTimes(saved ? 0 : 1);
    const seen = vi.fn();
    await runTui(async state => {
      seen(state.providerHint.filter(line => line.startsWith('Restart external model routing')));
      return { action: 'cancel', state };
    });
    expect(print.mock.calls.flat()).toEqual(saved ? [restartLine] : []);
    expect(seen).toHaveBeenCalledExactlyOnceWith(saved ? [restartLine] : []);
  });

  it('shows no restart line on a cold start, but one for an unproved listener or another path', async () => {
    const results: string[][] = [];
    for (const [error, binPath] of [['absent', '/fixture'], ['foreign', '/fixture'], ['absent', '/other']] as const) {
      await fs.writeFile(proxyFile(), JSON.stringify({ enabled: true, port: 49123, binPath }));
      vi.spyOn(relayIdentity, 'verifyRelayIdentity').mockResolvedValue({ ok: false, error });
      vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true,
        value: { binPath: '/fixture', npxWarning: false, version: '0.14.0' } });
      await runTui(async state => {
        results.push(state.providerHint.filter(line => line.includes('Restart external model routing')));
        return { action: 'cancel', state };
      });
    }
    expect(results).toEqual([[], [restartLine], [restartLine]]);
  });

  it('starts the listener probe while discovery is in progress', async () => {
    const events: string[] = [];
    let finishDiscovery: (value: ExternalModelCatalog) => void = () => {};
    const pending = new Promise<ExternalModelCatalog>(resolve => { finishDiscovery = resolve; });
    vi.mocked(relayIdentity.verifyRelayIdentity).mockImplementation(async () => {
      events.push('probe');
      finishDiscovery(catalog);
      return runningRelay(doctor.PINNED_RELAY_VERSION);
    });
    await runTui(async state => {
      events.push('picker');
      return { action: 'cancel', state };
    }, () => {
      events.push('discovery');
      return pending;
    });
    expect(events).toEqual(['discovery', 'probe', 'picker']);
  });

  it('opens with the proxy off from v2 cache only, without a probe or spawn', async () => {
    await fs.writeFile(proxyFile(), '{"enabled":false}');
    const cache = modelCacheDir(devflowDir());
    await fs.mkdir(cache, { recursive: true, mode: 0o700 });
    for (const [version, model] of [['v2', 'sol'], ['v1', 'old-sol']]) {
      await fs.writeFile(path.join(cache, `external-models-${version}-${doctor.PINNED_RELAY_VERSION}.json`), JSON.stringify({
        data: JSON.stringify(modelPayload([modelRow('codex', model)])), timestamp: Date.now(), ttl: MAX_TTL_MS,
      }));
    }
    await writeMapping('sol', 'old-sol');
    const proof = vi.mocked(relayIdentity.verifyRelayIdentity);
    const discover = vi.fn(modelDiscovery.discoverExternalModels);
    const spawn = vi.mocked(childProcess.spawn).mockClear();
    const seen = vi.fn();
    await runTui(async state => {
      seen(state.providerHint, state.rows.find(row => row.name === 'code')?.originalProvider,
        state.rows.find(row => row.name === 'review')?.originalProvider);
      return { action: 'cancel', state };
    }, discover);
    expect(proof).not.toHaveBeenCalled();
    expect(discover).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(seen).toHaveBeenCalledExactlyOnceWith(expect.not.arrayContaining([restartLine]), 'codex', undefined);
  });

  it.each([
    { status: 'busy', phase: 'reserved', pid: process.pid, reads: 0, models: ['kimi-test'] },
    { status: 'unknown', phase: 'reserved', pid: 987654321, reads: 0, models: ['kimi-test'] },
    { status: 'free', phase: 'running', pid: 987654321, reads: 1, models: undefined },
  ])('uses the correct sign-in evidence and keeps the $status marker', async ({ phase, pid, reads, models }) => {
    await signIn('signed_in');
    const marker = path.join(devflowDir(), doctor.DOCTOR_MARKER_NAME);
    const record = JSON.stringify({ v: 1, token: 'a'.repeat(32), phase, ownerPid: pid,
      childPid: phase === 'running' ? pid : null, at: 0 });
    await fs.writeFile(marker, record, { mode: 0o600 });
    vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true,
      value: { binPath: '/fixture', version: doctor.PINNED_RELAY_VERSION, npxWarning: false } });
    const viewRead = vi.mocked(doctor.readDoctorView).mockResolvedValue(parseDoctorJson(Buffer.from(JSON.stringify({
      schema: 1, version: doctor.PINNED_RELAY_VERSION, providers: [{ id: 'kimi', state: 'signed_out', expiresAt: null, renewable: false }],
    })), 0));
    const picker = vi.fn(async (state: AgentsViewState): Promise<terminal.TuiResult> => ({ action: 'cancel', state }));

    const result = await runTui(picker);

    expect(result.exitCode).toBeUndefined();
    expect(picker).toHaveBeenCalledOnce();
    expect({ reads: viewRead.mock.calls.length, models: picker.mock.lastCall?.[0].picker.models.get('kimi') })
      .toEqual({ reads, models });
    expect(await fs.readFile(marker, 'utf8')).toBe(record);
  });

  it('shows a new sign-in without writing state and saves a new provider before one refresh', async () => {
    await signIn('unknown');
    const base = '{"port":49123}\n';
    await fs.writeFile(routingFile(), base, { mode: 0o600 });
    const snapshotPath = path.join(devflowDir(), PROVIDER_STATE_FILE);
    const before = await fs.readFile(snapshotPath, 'utf8');
    const result = parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: doctor.PINNED_RELAY_VERSION, providers: [
      { id: 'kimi', state: 'signed_in', expiresAt: null, renewable: false },
    ] })), 0);
    const viewRead = vi.mocked(doctor.readDoctorView).mockResolvedValue(result);
    vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true,
      value: { binPath: '/fixture', version: doctor.PINNED_RELAY_VERSION, npxWarning: false } });
    vi.spyOn(proxyState, 'recordTrustedEntries').mockReturnValue({ nodePath: process.execPath, cliPath: '/fixture/cli.js' });
    vi.spyOn(modelDiscovery, 'getExternalModelsCached').mockReturnValue(catalog);
    const launchRefresh = sessionStart.launchProviderRefresh;
    let refresh: ReturnType<typeof refreshProviderState> | undefined;
    const preRefresh = vi.fn(async () => Promise.all([fs.readFile(mappingFile(), 'utf8'),
      fs.readFile(agentFile(), 'utf8'), fs.readFile(routingFile(), 'utf8')]));
    const spawnRefresh = vi.fn((_file: string, args: readonly string[]) => {
      refresh = refreshProviderState(devflowDir(), {
        claudeDir: args[args.indexOf('--claude-config-dir') + 1], ifStale: args.includes('--if-stale'), beforeRefresh: preRefresh,
      }, { resolveBin: async () => ({ ok: true, value: { binPath: '/fixture', version: doctor.PINNED_RELAY_VERSION, npxWarning: false } }),
        verifyIdentity: async () => runningRelay(doctor.PINNED_RELAY_VERSION), runDoctor: async () => result, readCatalog: () => catalog });
      return { once: vi.fn(), unref: vi.fn() };
    });
    vi.spyOn(sessionStart, 'launchProviderRefresh').mockImplementation((cli, dir, claudeDir, ifStale, onError) =>
      launchRefresh(cli, dir, claudeDir, ifStale, onError, spawnRefresh));
    await runTui(async state => {
      expect(viewRead).toHaveBeenCalledExactlyOnceWith({ binPath: '/fixture', configPath: routingFile(), devflowDir: devflowDir() });
      expect(vi.mocked(modelDiscovery.discoverExternalModels).mock.calls[0]?.[2]).toMatchObject({ bypassCache: true });
      expect(state.picker.models.get('kimi')).toEqual(['kimi-test']);
      expect(await fs.readFile(snapshotPath, 'utf8')).toBe(before);
      expect(await fs.readFile(routingFile(), 'utf8')).toBe(base);
      const cursor = state.rows.findIndex(row => row.name === 'code');
      return { action: 'save', state: reduce({ ...state, cursor, activeField: 'provider' }, 'right').state };
    });
    expect(spawnRefresh).toHaveBeenCalledExactlyOnceWith(process.execPath,
      ['/fixture/cli.js', 'proxy', '--refresh-state', '--background-refresh', '--claude-config-dir', path.join(os.homedir(), '.claude')],
      expect.objectContaining({ cwd: devflowDir() }));
    expect(await refresh).toBe('ok');
    expect(preRefresh).toHaveBeenCalledOnce();
    const [mapping, installed, preRouting] = await preRefresh.mock.results[0]?.value ?? [];
    expect(mapping).toBe(await fs.readFile(mappingFile(), 'utf8'));
    expect(JSON.parse(mapping ?? '{}').agents?.code).toEqual({ model: 'kimi-test', provider: 'kimi' });
    expect(installed).toMatch(/^model: sonnet$/m);
    expect(preRouting).toBe(base);
    expect(JSON.parse(await fs.readFile(routingFile(), 'utf8'))).toMatchObject({ providers: { kimi: {} } });
    expect(await fs.readFile(agentFile(), 'utf8')).toContain('model: kimi-test\nprovider: kimi\n');
  });

  it('shows sign-in state beside the configured model in --list without changing files', async () => {
    await signIn('unknown');
    await writeMapping('kimi-test', 'opus');
    const before = await Promise.all([fs.readFile(mappingFile(), 'utf8'), fs.readFile(agentFile(), 'utf8')]);
    vi.spyOn(modelDiscovery, 'getExternalModelsCached').mockReturnValue(catalog);
    const chunks: string[] = [];
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { chunks.push(String(chunk)); return true; });
    try {
      await agentsCommand.parseAsync(['--list'], { from: 'user' });
    } finally {
      agentsCommand.setOptionValue('list', undefined);
      output.mockRestore();
      vi.restoreAllMocks();
    }
    expect(stripAnsi(chunks.join('')).split('\n').find(line => line.startsWith('code '))).toContain('kimi-test (sign-in unknown)');
    expect(await Promise.all([fs.readFile(mappingFile(), 'utf8'), fs.readFile(agentFile(), 'utf8')])).toEqual(before);
  });

  it.each(['unknown', 'stale'] as const)('omits Codex families and does not promote a saved Codex model with %s evidence', async evidence => {
    const model = 'gpt-5.6-sol';
    const codexCatalog: ExternalModelCatalog = modelCatalog([modelRow('codex', model)]);
    expect(buildPickerAxes(codexCatalog, new Set(['codex'])).models.get('codex')).toEqual([model]);
    await writeMapping(model, 'opus');
    await fs.writeFile(path.join(devflowDir(), PROVIDER_STATE_FILE), JSON.stringify({
      schema: 1, relayCapable: true, checkStatus: 'ok', pendingSince: null,
      resultAt: Date.now() - (evidence === 'stale' ? PROVIDER_STATE_MAX_AGE_MS : 0),
      providers: [{ id: 'codex', active: true, state: evidence === 'stale' ? 'signed_in' : 'unknown', expiresAt: null, renewable: false }],
    }), { mode: 0o600 });
    vi.spyOn(modelDiscovery, 'getExternalModelsCached').mockReturnValue(codexCatalog);
    const save = vi.fn(async (state: AgentsViewState): Promise<terminal.TuiResult> => ({ action: 'save', state }));

    const result = await runTui(save, async () => codexCatalog);

    expect(result.exitCode).toBeUndefined();
    expect({
      providers: save.mock.lastCall?.[0].picker.providers,
      installedModelLine: /^model:.*$/m.exec(await fs.readFile(agentFile(), 'utf8'))?.[0],
    }).toEqual({ providers: ['claude'], installedModelLine: 'model: sonnet' });
  });

  it('omits a signed-out model from the picker and marks its saved row inactive', async () => {
    await signIn('signed_out');
    await writeMapping('kimi-test', 'opus');
    const seen = vi.fn();
    await runTui(async state => {
      const row = state.rows.find(row => row.name === 'code');
      seen(state.picker.providers, row && rowState(row, state), state.providerSignIn?.('kimi'));
      return { action: 'cancel', state };
    });

    expect(seen).toHaveBeenCalledWith(['claude'], 'saved-inactive', 'signed out');
  });
});

describe('selectCatalog — proxy-off reads from cache, not hard-coded {known:false}', () => {
  const STUB_MODELS_JSON = JSON.stringify(modelPayload([modelRow('codex', 'test1', { resolvedId: 'gpt-test-1' })]));

  let cacheDir: string;

  beforeEach(async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'df-select-catalog-'));
    cacheDir = path.join(tmpBase, 'models');
    await fs.mkdir(cacheDir, { mode: 0o700 });

    // Write a valid cache entry — key must start with "external-models-v2-"
    const envelope = JSON.stringify({
      data: STUB_MODELS_JSON,
      timestamp: Date.now(),
      ttl: MAX_TTL_MS,
    });
    await fs.writeFile(path.join(cacheDir, 'external-models-v2-test.json'), envelope, 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(path.dirname(cacheDir), { recursive: true, force: true });
  });

  it('proxy off + populated cache → catalog is known and contains cached external model names', () => {
    const catalog = selectCatalog({ phase: 'disabled' }, cacheDir);
    expect(catalog.known).toBe(true);
    if (!catalog.known) return; // never reached — type narrowing
    expect(catalog.rows.map(row => row.modelLine)).toContain('test1');
    expect(catalog.rows.map(row => row.modelLine)).not.toContain('gpt-test-1');
  });

  it('proxy off + populated cache → buildPickerAxes includes the alias (not canonical id) — Fix 1', () => {
    const catalog = selectCatalog({ phase: 'disabled' }, cacheDir);
    const cycle = buildPickerAxes(catalog, new Set(['codex'])).models.get('codex');
    expect(cycle).toContain('test1');
    expect(cycle).not.toContain('gpt-test-1');
    expect(buildPickerAxes(catalog, new Set()).providers).toEqual(['claude']);
  });

  it('proxy on → selectCatalog returns {known:false} (async discovery is the on-path)', () => {
    // The proxy-on TUI path starts discoverExternalModels async; selectCatalog
    // returns {known:false} as the synchronous placeholder.
    const catalog = selectCatalog({ phase: 'ready' }, cacheDir);
    expect(catalog.known).toBe(false);
  });

  it('proxy off + empty cache → catalog is {known:false}', async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'df-select-catalog-empty-'));
    const emptyDir = path.join(tmpBase, 'models');
    await fs.mkdir(emptyDir, { mode: 0o700 });
    const catalog = selectCatalog({ phase: 'disabled' }, emptyDir);
    expect(catalog.known).toBe(false);
    await fs.rm(tmpBase, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------
// GPT model dormancy warning info
// ---------------------------------------------------------------------------

describe('applySetMapping — GPT dormancy', () => {
  it('allows GPT model regardless of proxy state (proxy state checked at call site)', () => {
    const mapping: AgentMappingFile = { version: 1, agents: {} };
    const result = applySetMapping(mapping, 'code', { model: 'gpt-5.5' });
    expect(result.agents['code']?.model).toBe('gpt-5.5');
  });
});

// ---------------------------------------------------------------------------
// AC-P4: buildListRows makes 0 cache reads (no discovery on --list)
// ---------------------------------------------------------------------------

describe('AC-P4: buildListRows makes 0 cache reads', () => {
  // buildListRows receives the catalog as a parameter — it does NOT call
  // getExternalModelsCached or discoverExternalModels internally. Prove this via
  // two complementary methods:
  //
  // 1. Source-grep: the function body does not reference discovery functions.
  // 2. Functional: buildListRows works correctly when no cache directory exists at
  //    all — if it were reading the cache, it would need the directory to exist.

  let installDir: string;
  let devflowDir: string;

  beforeEach(async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-acp4-'));
    installDir = path.join(tmpBase, 'agents');
    devflowDir = path.join(tmpBase, 'devflow');
    await fs.mkdir(installDir, { recursive: true });
    await fs.mkdir(devflowDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(path.dirname(installDir), { recursive: true, force: true });
  });

  it('spy: buildListRows does not invoke getExternalModelsCached or discoverExternalModels', async () => {
    // AC-P4: --list must never trigger discovery. A source-grep passes even when
    // a discovery call is hidden one helper deep — a module-level spy catches that.
    const discoverSpy = vi.spyOn(modelDiscovery, 'discoverExternalModels');
    const getCachedSpy = vi.spyOn(modelDiscovery, 'getExternalModelsCached');
    try {
      const shippedDefaults = { coder: { model: 'sonnet' } };
      const mapping: AgentMappingFile = { version: 1, agents: {} };
      const catalog: ExternalModelCatalog = { known: false };
      await buildListRows({
        agentNames: ['code'],
        mapping,
        installDir,
        shippedDefaults,
        proxyEnabled: false,
        catalog,
      });
      expect(discoverSpy, 'buildListRows called discoverExternalModels — AC-P4 violation').not.toHaveBeenCalled();
      expect(getCachedSpy, 'buildListRows called getExternalModelsCached — AC-P4 violation').not.toHaveBeenCalled();
    } finally {
      discoverSpy.mockRestore();
      getCachedSpy.mockRestore();
    }
  });

  it('functional: buildListRows succeeds with no cache directory present (requires no cache read)', async () => {
    // If buildListRows read from a cache directory, it would fail (or skip) when
    // the directory is absent. It should succeed regardless — catalog is passed in.
    const shippedDefaults = { coder: { model: 'sonnet' } };
    const mapping: AgentMappingFile = { version: 1, agents: {} };
    const catalog: ExternalModelCatalog = { known: false };

    // No cache directory exists under devflowDir — passes catalog directly
    const rows = await buildListRows({
      agentNames: ['code'],
      mapping,
      installDir,
      shippedDefaults,
      proxyEnabled: false,
      catalog,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('code');
  });
});

// ---------------------------------------------------------------------------
// AC-P9: the --set validation and mapping steps make 0 spawns (both are pure)
// ---------------------------------------------------------------------------

describe('AC-P9: validateSetArgs and applySetMapping are synchronous (0 spawns)', () => {
  // Each --set try calls: getExternalModelsCached (sync read, no spawn) →
  // validateSetArgs (pure sync) → applySetMapping (pure sync). The command itself can
  // read the model list between two tries (D-SET-FILLS-LIST); these functions cannot.
  // Prove this by verifying that validateSetArgs and applySetMapping return
  // non-Promise values — spawning requires async/callback, not sync return.

  it('validateSetArgs returns synchronously (not a Promise)', () => {
    // A function that spawns must await the spawn result — it cannot return a
    // synchronous value. Checking the return value is not thenable proves it.
    const result = validateSetArgs({ model: 'sonnet' });
    // Must not be a Promise (thenables trigger microtask queues, not spawns)
    expect(result).not.toBeInstanceOf(Promise);
    expect(typeof (result as Record<string, unknown>)?.then).not.toBe('function');
    // Must have ok field (discriminated Result type)
    expect('ok' in result).toBe(true);
  });

  it('applySetMapping returns synchronously (not a Promise)', () => {
    const mapping: AgentMappingFile = { version: 1, agents: {} };
    const result = applySetMapping(mapping, 'code', { model: 'opus' });
    expect(result).not.toBeInstanceOf(Promise);
    expect(typeof (result as Record<string, unknown>)?.then).not.toBe('function');
    // Must have agents field (is an AgentMappingFile)
    expect('agents' in result).toBe(true);
  });

  it('spy: validateSetArgs and applySetMapping do not invoke discovery functions (0 spawns)', () => {
    // AC-P9: these two functions must make 0 spawns. A source import-grep can be evaded if child_process
    // is imported conditionally or spawning is wrapped in a helper. A module-level spy on
    // the discovery entry points (which are the only spawn paths in agents.ts) catches that.
    const discoverSpy = vi.spyOn(modelDiscovery, 'discoverExternalModels');
    const getCachedSpy = vi.spyOn(modelDiscovery, 'getExternalModelsCached');
    try {
      validateSetArgs({ model: 'sonnet' });
      const mapping: AgentMappingFile = { version: 1, agents: {} };
      applySetMapping(mapping, 'code', { model: 'opus' });
      expect(
        discoverSpy,
        'validateSetArgs or applySetMapping called discoverExternalModels — AC-P9 violation',
      ).not.toHaveBeenCalled();
      expect(
        getCachedSpy,
        'validateSetArgs or applySetMapping called getExternalModelsCached — AC-P9 violation',
      ).not.toHaveBeenCalled();
    } finally {
      discoverSpy.mockRestore();
      getCachedSpy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// T12: mergeTuiRowsIntoMapping — inertness guarantee (Fix 2)
// ---------------------------------------------------------------------------

function mergeEditedRows(rows: Parameters<typeof mergeTuiRowsIntoMapping>[0], mapping: AgentMappingFile) {
  return mergeTuiRowsIntoMapping(rows, mapping, mapping).mapping;
}

describe('T12: mergeTuiRowsIntoMapping', () => {
  const BASE_MAPPING: AgentMappingFile = {
    version: 1,
    agents: {
      code: { model: 'opus' },
      review: { model: 'sol' },
    },
  };

  function makeRow(overrides: Partial<{
    name: string; configuredModel: string; originalModel: string;
    configuredEffort: string; originalEffort: string;
  }> = {}): import('../src/cli/agents-view/state.js').AgentRow {
    return {
      name: overrides.name ?? 'code',
      shippedDefault: 'sonnet',
      configuredModel: overrides.configuredModel ?? 'default',
      originalModel: overrides.originalModel ?? 'default',
      configuredEffort: (overrides.configuredEffort ?? 'default') as 'default',
      originalEffort: (overrides.originalEffort ?? 'default') as 'default',
      shippedEffort: undefined,
      dormantModel: null,
      installed: true,
      inRegistry: true,
      worker: false,
    };
  }

  it('untouched row is preserved byte-identical — inertness guarantee', () => {
    // A row with configuredModel === originalModel must not modify the mapping.
    // This is the "inertness" guarantee: selecting a model and immediately
    // pressing Enter (without changing anything) must not dirty the mapping.
    const rows = [
      makeRow({ name: 'code', configuredModel: 'opus', originalModel: 'opus' }),
    ];
    const result = mergeEditedRows(rows, BASE_MAPPING);
    // The coder entry must be preserved exactly as-is
    expect(result.agents['code']).toEqual({ model: 'opus' });
    // Unrelated entries (reviewer) must also be untouched
    expect(result.agents['review']).toEqual({ model: 'sol' });
  });

  it.each([true, false])('preserves the saved Cursor row with proxy enabled = %s', proxyEnabled => {
    const savedModel = 'cursor:paid';
    const mapping: AgentMappingFile = { version: 1, agents: { code: { model: savedModel, effort: 'high' } } };
    const row = buildRow({
      name: 'code', shippedDefault: 'sonnet', savedModel, savedEffort: 'high',
      proxyEnabled, installed: true, inRegistry: true,
    });

    expect(JSON.stringify(mergeEditedRows([row], mapping))).toBe(JSON.stringify(mapping));
  });

  it('dirty model row writes the new model', () => {
    const rows = [
      makeRow({ name: 'code', configuredModel: 'sonnet', originalModel: 'opus' }),
    ];
    const result = mergeEditedRows(rows, BASE_MAPPING);
    expect(result.agents['code']).toEqual({ model: 'sonnet' });
  });

  it('resetting model to "default" deletes the model key', () => {
    const rows = [
      makeRow({ name: 'code', configuredModel: 'default', originalModel: 'opus' }),
    ];
    const result = mergeEditedRows(rows, BASE_MAPPING);
    // model key deleted; empty entry is also removed
    expect(result.agents['code']).toBeUndefined();
  });

  it('dirty effort row writes the new effort', () => {
    const rows = [
      makeRow({ name: 'code', configuredModel: 'opus', originalModel: 'opus',
                 configuredEffort: 'high', originalEffort: 'default' }),
    ];
    const result = mergeEditedRows(rows, BASE_MAPPING);
    expect(result.agents['code']).toEqual({ model: 'opus', effort: 'high' });
  });

  it('pure function — does not mutate original mapping', () => {
    const frozen = {
      version: 1 as const,
      agents: Object.freeze({ code: Object.freeze({ model: 'opus' }) }),
    };
    const rows = [
      makeRow({ name: 'code', configuredModel: 'sonnet', originalModel: 'opus' }),
    ];
    // Must not throw (mutation of frozen object throws in strict mode)
    expect(() => mergeEditedRows(rows, frozen as AgentMappingFile)).not.toThrow();
    // Original mapping is untouched
    expect(frozen.agents['code']).toEqual({ model: 'opus' });
  });

  it('dormant row cycled back to its saved GPT model is inert (no write)', () => {
    // A dormant row has originalModel='default' (proxy-off fallback) but
    // dormantModel='gpt-5.5' (the saved GPT model). If the user cycles
    // to 'gpt-5.5', isDirtyModel returns false (not a change). The merge
    // must treat the row as inert — not re-write 'gpt-5.5' over 'default'.
    const mapping: AgentMappingFile = {
      version: 1,
      agents: { code: { model: 'gpt-5.5' } },
    };
    const row: import('../src/cli/agents-view/state.js').AgentRow = {
      name: 'code',
      shippedDefault: 'sonnet',
      configuredModel: 'gpt-5.5',  // user cycled to the dormant model
      originalModel: 'default',     // proxy-off display fallback at init
      configuredEffort: 'default',
      originalEffort: 'default',
      shippedEffort: undefined,
      dormantModel: 'gpt-5.5',     // the saved GPT model
      installed: true,
      inRegistry: true,
      worker: false,
    };
    const originalEntry = mapping.agents['code'];
    const result = mergeEditedRows([row], mapping);
    // Must be byte-identical — no write occurred
    expect(result.agents['code']).toEqual({ model: 'gpt-5.5' });
    // F12: reference identity — the entry must be the SAME object (dormant short-circuit
    // returns the original entry, not a new object with the same shape). A structural
    // toEqual test passes either way; Object.is catches the difference.
    expect(Object.is(result.agents['code'], originalEntry)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// AC-P3-LIST: --list AGENT cell format and --set round-trip
//
// The AGENT column in --list output must be lowercase identifiers that users
// can copy directly into `devflow agents --set <agent>`. Capitalization is
// TUI-only (formatAgentName is called only in render.ts, never in agents.ts).
// ---------------------------------------------------------------------------

describe('AC-P3-LIST: --list AGENT cell is a lowercase identifier', () => {
  let installDir: string;

  beforeEach(async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-list-fmt-'));
    installDir = path.join(tmpBase, 'agents');
    await fs.mkdir(installDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(path.dirname(installDir), { recursive: true, force: true });
  });

  it('every AGENT name from buildListRows matches ^[a-z0-9-]+$ (no capitals)', async () => {
    // The AGENT cell is stripAnsi(row.name) — the raw registry name.
    // Registry names are lowercase kebab-case; capitals must NEVER appear.
    const agentNames = getAllAgentNames();
    expect(agentNames.length).toBeGreaterThan(0);

    const mapping: AgentMappingFile = { version: 1, agents: {} };
    const shippedDefaults = Object.fromEntries(
      agentNames.map(n => [n, { model: 'sonnet' }]),
    );
    const rows = await buildListRows({
      agentNames,
      mapping,
      installDir,
      shippedDefaults,
      proxyEnabled: false,
    });

    const AGENT_CELL_PATTERN = /^[a-z0-9-]+$/;
    for (const row of rows) {
      expect(
        row.name,
        `AGENT cell "${row.name}" contains non-lowercase or non-identifier chars`,
      ).toMatch(AGENT_CELL_PATTERN);
    }
  });

  it('a name taken from --list round-trips through --set validation (getAllAgentNames contains it)', async () => {
    // --set validates agent names against getAllAgentNames() (plus orphan keys).
    // Any name that appears in buildListRows output must therefore be in
    // getAllAgentNames() — ensuring a user who copies from --list can use --set.
    const agentNames = getAllAgentNames();
    expect(agentNames.length).toBeGreaterThan(0);

    const mapping: AgentMappingFile = { version: 1, agents: {} };
    const shippedDefaults = Object.fromEntries(
      agentNames.map(n => [n, { model: 'sonnet' }]),
    );
    const rows = await buildListRows({
      agentNames,
      mapping,
      installDir,
      shippedDefaults,
      proxyEnabled: false,
    });

    const registrySet = new Set(getAllAgentNames());
    for (const row of rows) {
      // Every name from --list must be recognised by --set's validation.
      expect(
        registrySet.has(row.name),
        `Agent "${row.name}" from --list is not in getAllAgentNames() — --set would reject it`,
      ).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// AC-B11: formatListOutput — saved-inactive renders with (proxy off) detail
//
// Plan requires: --list composes `saved-inactive (proxy off)` for the dormant
// state. The TUI STATE column stays bare `saved-inactive` (width math assumes 14).
// ---------------------------------------------------------------------------

describe('formatListOutput (AC-B11): saved-inactive renders (proxy off) suffix', () => {
  const makeRow = (state: ListRow['state']): ListRow => ({
    name: 'code',
    defaultModel: 'sonnet',
    configured: 'gpt-5.5',
    effort: 'default',
    state,
  });

  it('renders "saved-inactive (proxy off)" — NOT bare "saved-inactive"', () => {
    const output = formatListOutput([makeRow('saved-inactive')], false);
    expect(output).toContain('saved-inactive (proxy off)');
    expect(output).not.toContain('saved — inactive');
  });

  it('does NOT add proxy-off suffix to active state', () => {
    const output = formatListOutput([makeRow('active')], true);
    expect(output).not.toContain('(proxy off)');
    expect(output).toContain('active');
  });
});

// ---------------------------------------------------------------------------
// D-SHIPPED-EFFORT: the `inherit` effort sentinel at the CLI boundary
// ---------------------------------------------------------------------------

describe('validateSetArgs — effort inherit', () => {
  it('accepts --effort inherit for an agent', () => {
    expect(validateSetArgs({ effort: 'inherit' }).ok).toBe(true);
    expect(validateSetArgs({ effort: 'inherit' }, { known: false }, 'code').ok).toBe(true);
  });

  it('lists inherit among the valid efforts in the unknown-effort error', () => {
    const result = validateSetArgs({ effort: 'turbo' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('inherit');
  });

  it('does not make inherit a valid MODEL (model-side inherit is a separate decision)', () => {
    // Cache miss: the charset gate admits it, as it always has; with a known catalog
    // it is rejected because CLAUDE_MODEL_ALIASES does not list it. Neither is changed here.
    const catalog: ExternalModelCatalog = modelCatalog([modelRow('codex', 'sol')]);
    expect(validateSetArgs({ model: 'inherit' }, catalog, 'code').ok).toBe(false);
  });
});

describe('devflow agents --effort help', () => {
  it('lists the levels, default and inherit', async () => {
    const { agentsCommand } = await import('../src/cli/commands/agents.js');
    const help = stripAnsi(agentsCommand.helpInformation());
    for (const word of [...EFFORT_LEVELS, 'default', 'inherit']) {
      expect(help, word).toContain(word);
    }
  });
});

describe('applySetMapping — effort inherit', () => {
  it('stores inherit as the effort', () => {
    const result = applySetMapping({ version: 1, agents: {} }, 'code', { effort: 'inherit' });
    expect(result.agents['code']?.effort).toBe('inherit');
  });

  it('"default" removes a stored inherit so the shipped effort applies again', () => {
    const mapping: AgentMappingFile = { version: 1, agents: { code: { effort: 'inherit' } } };
    const result = applySetMapping(mapping, 'code', { effort: 'default' });
    expect(result.agents['code']?.effort).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// D-WORKER-AGENTS: --set memory
// ---------------------------------------------------------------------------

describe('validateSetArgs — worker agents (memory)', () => {
  const MEMORY = 'memory';

  it('accepts a Claude alias, a full claude- identifier and "default" for the model', () => {
    for (const model of ['sonnet', 'haiku', 'default', 'claude-sonnet-4-6']) {
      expect(validateSetArgs({ model }, { known: false }, MEMORY).ok, model).toBe(true);
    }
  });

  it('accepts a level and "default" for the effort', () => {
    for (const effort of ['default', ...EFFORT_LEVELS]) {
      expect(validateSetArgs({ effort }, { known: false }, MEMORY).ok, effort).toBe(true);
    }
  });

  it('rejects an external model with a worker-specific error', () => {
    const result = validateSetArgs({ model: 'gpt-5' }, { known: false }, MEMORY);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('gpt-5');
  });

  it('rejects an external model even when the catalog lists it (no catalog lookup)', () => {
    const catalog: ExternalModelCatalog = modelCatalog([modelRow('codex', 'sol', { resolvedId: 'gpt-5.6-sol' })]);
    expect(validateSetArgs({ model: 'sol' }, catalog, MEMORY).ok).toBe(false);
    expect(validateSetArgs({ model: 'gpt-5.6-sol' }, catalog, MEMORY).ok).toBe(false);
  });

  it('rejects inherit as a worker model and as a worker effort', () => {
    expect(validateSetArgs({ model: 'inherit' }, { known: false }, MEMORY).ok).toBe(false);
    expect(validateSetArgs({ effort: 'inherit' }, { known: false }, MEMORY).ok).toBe(false);
  });

  it('rejects a hostile model string before the worker domain', () => {
    expect(validateSetArgs({ model: 'claude-x\ntools: [bash]' }, { known: false }, MEMORY).ok).toBe(false);
  });

  it('rejects the whole call when either value is out of domain', () => {
    expect(validateSetArgs({ model: 'sonnet', effort: 'inherit' }, { known: false }, MEMORY).ok).toBe(false);
  });

  it('still requires at least one of --model or --effort', () => {
    expect(validateSetArgs({}, { known: false }, MEMORY).ok).toBe(false);
  });

  it('leaves the ordinary-agent rules alone: an external model is fine for code', () => {
    expect(validateSetArgs({ model: 'gpt-5' }, modelCatalog([modelRow('codex', 'gpt-5')]), 'code').ok).toBe(true);
  });
});

describe('applySetMapping — a worker entry', () => {
  it('persists agents.memory as {model, effort}', () => {
    const result = applySetMapping({ version: 1, agents: {} }, 'memory', { model: 'sonnet', effort: 'medium' });
    expect(result.agents['memory']).toEqual({ model: 'sonnet', effort: 'medium' });
  });
});

// ---------------------------------------------------------------------------
// Shared EFFORT display and the worker row (--list)
// ---------------------------------------------------------------------------

describe('buildListRows — shipped effort', () => {
  let installDir: string;

  beforeEach(async () => {
    installDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-list-effort-'));
  });

  afterEach(async () => {
    await fs.rm(installDir, { recursive: true, force: true });
  });

  it('carries the shipped effort and keeps the configured effort as "default"', async () => {
    const rows = await buildListRows({
      agentNames: ['code'],
      mapping: { version: 1, agents: {} },
      installDir,
      shippedDefaults: { code: { model: 'sonnet', effort: 'medium' } },
      proxyEnabled: false,
    });
    expect(rows[0].shippedEffort).toBe('medium');
    expect(rows[0].effort).toBe('default');
  });

  it('an agent that ships no effort carries none', async () => {
    const rows = await buildListRows({
      agentNames: ['code'],
      mapping: { version: 1, agents: {} },
      installDir,
      shippedDefaults: { code: { model: 'sonnet' } },
      proxyEnabled: false,
    });
    expect(rows[0].shippedEffort).toBeUndefined();
  });

  it('shows a stored inherit as the effort', async () => {
    const rows = await buildListRows({
      agentNames: ['code'],
      mapping: { version: 1, agents: { code: { effort: 'inherit' } } },
      installDir,
      shippedDefaults: { code: { model: 'sonnet', effort: 'medium' } },
      proxyEnabled: false,
    });
    expect(rows[0].effort).toBe('inherit');
  });
});

describe('buildWorkerListRows', () => {
  it('yields the memory row with the shipped worker defaults when no entry exists', () => {
    expect(buildWorkerListRows({ version: 1, agents: {} })).toEqual([
      {
        name: 'memory',
        defaultModel: 'claude-sonnet-5-5',
        configured: 'default',
        provider: 'claude',
        effort: 'default',
        shippedEffort: 'high',
        state: 'worker',
      },
    ]);
  });

  it('shows the configured model and effort', () => {
    const [row] = buildWorkerListRows({ version: 1, agents: { memory: { model: 'sonnet', effort: 'medium' } } });
    expect(row.configured).toBe('sonnet');
    expect(row.effort).toBe('medium');
    expect(row.state).toBe('worker');
  });

  it('never consults the install directory: the worker row cannot be dormant or not installed', () => {
    const [row] = buildWorkerListRows({ version: 1, agents: { memory: { model: 'sonnet' } } });
    expect(row.state).toBe('worker');
  });
});

describe('formatListOutput — EFFORT cell and the worker row', () => {
  const strip = (s: string): string => stripAnsi(s);
  const agentRow = (overrides: Partial<ListRow> = {}): ListRow => ({
    name: 'code',
    defaultModel: 'sonnet',
    configured: 'default',
    effort: 'default',
    state: 'active',
    ...overrides,
  });
  const workerRow = (overrides: Partial<ListRow> = {}): ListRow => ({
    name: 'memory',
    defaultModel: 'claude-sonnet-5-5',
    configured: 'default',
    effort: 'default',
    shippedEffort: 'high',
    provider: 'claude',
    state: 'worker',
    ...overrides,
  });
  const lineFor = (output: string, name: string): string => {
    const line = strip(output).split('\n').find(l => l.startsWith(name));
    if (line === undefined) throw new Error(`no ${name} row in:\n${output}`);
    return line;
  };

  it('renders default (medium) in full when the shipped source carries an effort', () => {
    const line = lineFor(formatListOutput([agentRow({ shippedEffort: 'medium' })], false), 'code');
    expect(line).toMatch(/default \(medium\)\s+active/);
  });

  it('renders plain "default" when the shipped source carries no effort', () => {
    const line = lineFor(formatListOutput([agentRow()], false), 'code');
    expect(line).not.toContain('default (');
  });

  it('a configured level wins over the shipped effort', () => {
    const line = lineFor(formatListOutput([agentRow({ effort: 'high', shippedEffort: 'medium' })], false), 'code');
    expect(line).toContain('high');
    expect(line).not.toContain('default (medium)');
  });

  it('renders a stored inherit', () => {
    const line = lineFor(formatListOutput([agentRow({ effort: 'inherit', shippedEffort: 'medium' })], false), 'code');
    expect(line).toContain('inherit');
    expect(line).not.toContain('default (medium)');
  });

  it('truncates no EFFORT cell for any level', () => {
    for (const level of EFFORT_LEVELS) {
      const line = lineFor(formatListOutput([agentRow({ shippedEffort: level })], false), 'code');
      expect(line, level).toMatch(new RegExp(`default \\(${level}\\)\\s+active`));
      expect(line, level).toContain(`default (${level})`);
    }
  });

  it('renders the worker row: DEFAULT claude-sonnet-5-5, EFFORT default (high), STATE worker', () => {
    const line = lineFor(formatListOutput([agentRow(), workerRow()], false), 'memory');
    expect(line).toMatch(/^memory\s+claude-sonnet-5-5\s+Claude\s+default\s+default \(high\)\s+worker$/);
  });

  it('widens DEFAULT to the longest shipped default: a full model identifier is not cut and every column stays aligned', () => {
    const lines = strip(formatListOutput([agentRow(), workerRow()], false)).split('\n');
    const header = lines[0];
    const configuredAt = header.indexOf('MODEL');
    expect(configuredAt).toBeGreaterThan(0);
    for (const name of ['code', 'memory']) {
      const line = lines.find(l => l.startsWith(name));
      expect(line, name).toBeDefined();
      expect(line!.slice(configuredAt), name).toMatch(/^default\s/);
    }
    expect(lines.find(l => l.startsWith('memory'))).toContain(' claude-sonnet-5-5 ');
  });

  it('widens MODEL to the longest configured model: a 17-character identifier is not cut and the EFFORT column stays aligned', () => {
    const lines = strip(formatListOutput(
      [agentRow({ configured: 'claude-sonnet-4-6' }), workerRow({ configured: 'claude-opus-4-1-20250805' })],
      false,
    )).split('\n');
    const effortAt = lines[0].indexOf('EFFORT');
    expect(effortAt).toBeGreaterThan(0);
    expect(lines.find(l => l.startsWith('code'))).toContain(' claude-sonnet-4-6 ');
    expect(lines.find(l => l.startsWith('memory'))).toContain(' claude-opus-4-1-20250805 ');
    for (const name of ['code', 'memory']) {
      const line = lines.find(l => l.startsWith(name));
      expect(line!.slice(effortAt), name).toMatch(/^default/);
    }
  });

  it('keeps MODEL at 16 characters when every configured value is shorter', () => {
    const lines = strip(formatListOutput([agentRow()], false)).split('\n');
    // AGENT 20 + 2, DEFAULT 10 + 2, PROVIDER 8 + 2, MODEL 16 + 2.
    expect(lines[0].indexOf('EFFORT')).toBe(62);
  });

  it('the footer counts agent rows only: totals are the same with and without a configured memory entry', () => {
    const bare = strip(formatListOutput([agentRow(), workerRow()], false));
    const configured = strip(formatListOutput(
      [agentRow(), workerRow({ configured: 'sonnet', effort: 'medium' })],
      false,
    ));
    const footerOf = (out: string): string => out.split('\n').filter(l => l.includes('installed')).at(-1) ?? '';
    expect(footerOf(bare)).toContain('1/1 installed · 0 configured');
    expect(footerOf(configured)).toBe(footerOf(bare));
  });

  it('an agent row configured to a shipped-effort-bearing default still counts as unconfigured', () => {
    // The display string "default (medium)" is not a configuration.
    const out = strip(formatListOutput([agentRow({ shippedEffort: 'medium' })], false));
    expect(out).toContain('1/1 installed · 0 configured');
  });

  it('an inherit effort counts as configured', () => {
    const out = strip(formatListOutput([agentRow({ effort: 'inherit' })], false));
    expect(out).toContain('1/1 installed · 1 configured');
  });
});

// ---------------------------------------------------------------------------
// TUI save: inherit and the worker row
// ---------------------------------------------------------------------------

describe('mergeTuiRowsIntoMapping — inherit and the worker row', () => {
  const row = (overrides: Partial<import('../src/cli/agents-view/state.js').AgentRow>): import('../src/cli/agents-view/state.js').AgentRow => ({
    name: 'code',
    shippedDefault: 'sonnet',
    shippedEffort: undefined,
    configuredModel: 'default',
    originalModel: 'default',
    configuredEffort: 'default',
    originalEffort: 'default',
    dormantModel: null,
    installed: true,
    inRegistry: true,
    worker: false,
    ...overrides,
  });

  it('a dirty effort row persists inherit', () => {
    const result = mergeEditedRows(
      [row({ configuredEffort: 'inherit', originalEffort: 'default' })],
      { version: 1, agents: {} },
    );
    expect(result.agents['code']).toEqual({ effort: 'inherit' });
  });

  it('cycling an inherit row back to default removes the key', () => {
    const result = mergeEditedRows(
      [row({ configuredEffort: 'default', originalEffort: 'inherit' })],
      { version: 1, agents: { code: { effort: 'inherit' } } },
    );
    expect(result.agents['code']).toBeUndefined();
  });

  it('a dirty worker row writes agents.memory and leaves agent entries alone', () => {
    const result = mergeEditedRows(
      [row({ name: 'memory', worker: true, shippedDefault: 'claude-sonnet-5-5', shippedEffort: 'high', installed: false, inRegistry: false,
             configuredModel: 'sonnet', originalModel: 'default', configuredEffort: 'medium', originalEffort: 'default' })],
      { version: 1, agents: { code: { model: 'opus' } } },
    );
    expect(result.agents['memory']).toEqual({ model: 'sonnet', effort: 'medium' });
    expect(result.agents['code']).toEqual({ model: 'opus' });
  });

  it('an untouched worker row writes nothing', () => {
    const mapping: AgentMappingFile = { version: 1, agents: { memory: { model: 'sonnet' } } };
    const result = mergeEditedRows(
      [row({ name: 'memory', worker: true, configuredModel: 'sonnet', originalModel: 'sonnet' })],
      mapping,
    );
    expect(result.agents['memory']).toEqual({ model: 'sonnet' });
  });
});
