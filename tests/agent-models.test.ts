import { PINNED_RELAY_VERSION } from '../src/core/doctor-json.js';
import { modelCatalog, modelPayload, modelRow } from './fixtures/model-catalog.js';
import { buildProviderView } from '../src/core/provider-fallback.js';
import * as relayIdentity from '../src/core/relay-identity.js';
/**
 * Tests for src/core/agent-models.ts
 *
 * TDD: these tests were written BEFORE the implementation.
 * Protocol: RED → GREEN → REFACTOR.
 *
 * Coverage:
 *  - Mapping schema: parse/validation (bad JSON, wrong version, invalid effort,
 *    unknown agents preserved)
 *  - resolveEffective matrix (proxy on/off × claude/GPT/default model × effort set/unset)
 *  - Convergence idempotency (apply twice → second pass all unchanged)
 *  - Unknown-agent skip
 *  - Malformed-file warn
 *  - countExternalMappedAgents
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  LEGACY_AGENT_KEYS,
  carryAgentOverrides,
  canonicaliseAgentKeys,
  parseAgentMappingEnvelope,
  readAgentMapping,
  saveAgentMapping,
  saveAgentMappingEnvelope,
  resolveEffective,
  countExternalMappedAgents,
  countHeldAgents,
  readHeldCount,
  readInstalledAgentNames,
  readInstalledFallbackSources,
  readInstalledFallbackUses,
  reapplyAgentMapping,
  revertExternalAgents,
  loadShippedAgentDefaults,
  EFFORT_LEVELS,
  type AgentMapping,
  type AgentMappingFile,
} from '../src/core/agent-models.js';
import { modelCacheDir, writeCache } from '../src/core/cache.js';
import { CLAUDE_MODEL_ALIASES } from '../src/core/external-models.js';
import { OVERRIDE_FILE } from '../src/core/proxy-providers-override.js';
import { getAllAgentNames } from '../src/core/plugins.js';
import { resolveAgentSource } from './helpers.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import * as locks from '../src/core/proxy-update-lock.js';
import { PROVIDER_STATE_FILE, PROVIDER_STATE_MAX_AGE_MS } from '../src/core/provider-state-file.js';
import { reapplyAgentMappingLocked } from '../src/core/agent-models.js';
import { buildPickerAxes } from '../src/cli/agents-view/state.js';
import { readProviderView } from '../src/core/provider-fallback.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function tmpDir(): string {
  // Create in beforeEach; stored in test-local variable
  throw new Error('use beforeEach');
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

describe('constants', () => {
  it('CLAUDE_MODEL_ALIASES contains the expected aliases', () => {
    expect(CLAUDE_MODEL_ALIASES).toContain('haiku');
    expect(CLAUDE_MODEL_ALIASES).toContain('sonnet');
    expect(CLAUDE_MODEL_ALIASES).toContain('opus');
    expect(CLAUDE_MODEL_ALIASES).toContain('fable');
    expect(CLAUDE_MODEL_ALIASES).toHaveLength(4);
  });

  it('EFFORT_LEVELS contains the expected levels', () => {
    expect(EFFORT_LEVELS).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });
});

// ---------------------------------------------------------------------------
// readAgentMapping / saveAgentMapping
// ---------------------------------------------------------------------------

describe('readAgentMapping', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-agent-models-test-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('returns empty mapping when file is absent', async () => {
    const result = await readAgentMapping(dir);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.agents).toEqual({});
      expect(result.value.version).toBe(1);
    }
  });

  it('rejects a mapping beyond the byte or row limit', async () => {
    const file = path.join(dir, 'agent-models.json');
    const agents = Object.fromEntries(Array.from({ length: 1025 }, (_, index) => [`agent-${index}`, {}]));
    for (const text of [' '.repeat(256 * 1024 + 1), JSON.stringify({ version: 1, agents })]) {
      await fs.writeFile(file, text);
      expect((await readAgentMapping(dir)).ok).toBe(false);
      expect(await fs.readFile(file, 'utf8')).toBe(text);
    }
    expect((await saveAgentMapping(dir, { version: 1, agents })).ok).toBe(false);
  });

  it('parses a valid mapping file', async () => {
    const data: AgentMappingFile = {
      version: 1,
      agents: {
        code: { model: 'gpt-5.6-sol' },
        review: { model: 'opus', effort: 'high' },
      },
    };
    await fs.writeFile(path.join(dir, 'agent-models.json'), JSON.stringify(data), 'utf-8');
    const result = await readAgentMapping(dir);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.agents['code']).toEqual({ model: 'gpt-5.6-sol' });
      expect(result.value.agents['review']).toEqual({ model: 'opus', effort: 'high' });
    }
  });

  it('reads a mapping through a symbolic link', async () => {
    const mapping = { version: 1, agents: { review: { model: 'opus' } } };
    const target = path.join(dir, 'mapping.json');
    await fs.writeFile(target, JSON.stringify(mapping));
    await fs.symlink(target, path.join(dir, 'agent-models.json'));

    expect(await readAgentMapping(dir)).toEqual({ ok: true, value: mapping });
  });

  it('round trips the primary, ordered fallbacks and triggers without a derived name', async () => {
    const data = { version: 1, agents: { code: {
      model: 'claude-opus-4-7', effort: 'high', fallback: ['kimi-k2', 'sol'], triggers: ['limit', 'server_error'],
    } } } as const;
    const file = path.join(dir, 'agent-models.json');
    await fs.writeFile(file, JSON.stringify(data));
    const read = await readAgentMapping(dir);
    expect(read).toEqual({ ok: true, value: data });
    if (!read.ok) return;
    expect(await saveAgentMapping(dir, read.value)).toMatchObject({ ok: true });
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual(data);
    // A version 1 reader that only understands model and effort still sees the primary.
    const legacy: { version: 1; agents: Record<string, { model: string; effort: string }> } = JSON.parse(await fs.readFile(file, 'utf8'));
    const { model, effort } = legacy.agents.code;
    expect(resolveEffective('code', { version: legacy.version, agents: { code: { model, effort: effort === 'high' ? effort : undefined } } },
      {}, false)).toEqual({ model: 'claude-opus-4-7', effort: 'high' });
  });

  it.each([
    [{ fallback: ['sol', 'sol'], triggers: ['limit'] }, {}],
    [{ fallback: ['gemini:neon'] }, {}],
    [{ fallback: Array(4).fill('sol') }, {}],
    [{ fallback: ['sol,other'] }, {}],
    [{ fallback: [' sol'] }, {}],
    [{ fallback: ['sol', 1] }, {}],
    [{ fallback: 'sol' }, {}],
    [{ triggers: ['limit'] }, {}],
    [{ fallback: ['sol'], triggers: ['overload'] }, { fallback: ['sol'] }],
    [{ fallback: ['sol'], triggers: ['limit', 'limit'] }, { fallback: ['sol'] }],
  ])('drops invalid fallback fields with a warning: %j', async (invalid, kept) => {
    const warnings: string[] = [];
    await fs.writeFile(path.join(dir, 'agent-models.json'), JSON.stringify({ agents: { code: { model: 'opus', ...invalid } } }));
    const read = await readAgentMapping(dir, { onWarning: warning => warnings.push(warning) });
    expect(read).toEqual({ ok: true, value: { version: 1, agents: { code: { model: 'opus', ...kept } } } });
    expect(warnings).not.toHaveLength(0);
    expect(warnings[0]).toContain('code');
  });

  it('drops fallback fields for the memory worker and keeps the effort', async () => {
    const warnings: string[] = [];
    await fs.writeFile(path.join(dir, 'agent-models.json'), JSON.stringify({
      agents: { memory: { effort: 'low', fallback: ['sol'], triggers: ['limit'] } },
    }));
    expect(await readAgentMapping(dir, { onWarning: warning => warnings.push(warning) })).toEqual({
      ok: true, value: { version: 1, agents: { memory: { effort: 'low' } } },
    });
    expect(warnings).toEqual([expect.stringContaining('memory')]);
  });

  it('keeps a qualified agent model and warns when the same name is used for memory', async () => {
    const model = 'kimi:k2.5';
    const warnings: string[] = [];
    await fs.writeFile(path.join(dir, 'agent-models.json'), JSON.stringify({
      version: 1, agents: { code: { model }, memory: { model, effort: 'low' } },
    }));

    const result = await readAgentMapping(dir, { onWarning: (warning) => warnings.push(warning) });

    expect(result.ok && result.value.agents).toEqual({ code: { model }, memory: {} });
    expect(warnings).toEqual([expect.stringContaining('worker "memory"')]);
  });

  it('returns error for bad JSON', async () => {
    await fs.writeFile(path.join(dir, 'agent-models.json'), 'not-json{{{', 'utf-8');
    const result = await readAgentMapping(dir);
    expect(result.ok).toBe(false);
  });

  it('tolerates wrong version — still reads agents', async () => {
    const data = { version: 99, agents: { code: { model: 'opus' } } };
    await fs.writeFile(path.join(dir, 'agent-models.json'), JSON.stringify(data), 'utf-8');
    const result = await readAgentMapping(dir);
    // Tolerant: still parse what we can
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.agents['code']).toBeDefined();
    }
  });

  it('drops invalid effort values with warning', async () => {
    const data = {
      version: 1,
      agents: {
        code: { model: 'opus', effort: 'turbo-invalid' },
        review: { model: 'haiku', effort: 'high' },
      },
    };
    await fs.writeFile(path.join(dir, 'agent-models.json'), JSON.stringify(data), 'utf-8');
    const warnings: string[] = [];
    const result = await readAgentMapping(dir, { onWarning: (w) => warnings.push(w) });
    expect(result.ok).toBe(true);
    if (result.ok) {
      // Invalid effort for coder is dropped
      expect(result.value.agents['code']?.effort).toBeUndefined();
      // Valid effort for reviewer preserved
      expect(result.value.agents['review']?.effort).toBe('high');
    }
    // Warning was emitted for the invalid effort
    expect(warnings.some(w => w.includes('code') || w.includes('effort'))).toBe(true);
  });

  it('preserves unknown agent names (plugin may not be installed)', async () => {
    const data = {
      version: 1,
      agents: {
        'unknown-future-agent': { model: 'opus' },
        code: { model: 'sonnet' },
      },
    };
    await fs.writeFile(path.join(dir, 'agent-models.json'), JSON.stringify(data), 'utf-8');
    const result = await readAgentMapping(dir);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.agents['unknown-future-agent']).toBeDefined();
      expect(result.value.agents['code']).toBeDefined();
    }
  });

  it('F1: tolerates a BOM-prefixed JSON file (BOM stripped before parse)', async () => {
    // Windows editors often prepend U+FEFF to JSON files; JSON.parse rejects it.
    // parseAgentMappingEnvelope strips the BOM — readAgentMapping must share that path.
    const data = { version: 1, agents: { code: { model: 'opus' } } };
    const bom = '﻿';
    await fs.writeFile(path.join(dir, 'agent-models.json'), bom + JSON.stringify(data), 'utf-8');
    const result = await readAgentMapping(dir);
    expect(result.ok, 'BOM-prefixed file must be parseable (not an Err)').toBe(true);
    if (result.ok) {
      expect(result.value.agents['code']).toEqual({ model: 'opus' });
    }
  });
});

describe('saveAgentMapping', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-agent-models-save-test-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('writes and round-trips a mapping', async () => {
    const mapping: AgentMappingFile = {
      version: 1,
      agents: {
        code: { model: 'gpt-5.6-sol' },
      },
    };
    const saveResult = await saveAgentMapping(dir, mapping);
    expect(saveResult.ok).toBe(true);

    const readResult = await readAgentMapping(dir);
    expect(readResult.ok).toBe(true);
    if (readResult.ok) {
      expect(readResult.value.agents['code']?.model).toBe('gpt-5.6-sol');
    }
  });

  it('creates the directory if it does not exist', async () => {
    const nested = path.join(dir, 'nested', 'devflow');
    const mapping: AgentMappingFile = { version: 1, agents: {} };
    const result = await saveAgentMapping(nested, mapping);
    expect(result.ok).toBe(true);

    const readResult = await readAgentMapping(nested);
    expect(readResult.ok).toBe(true);
  });

  it.each([
    ['a mismatched agent pair', 'code', 'opus'],
    ['a mismatched worker pair', 'memory', 'sonnet'],
    ['an agreeing external worker pair', 'memory', 'kimi:neon'],
  ])('refuses %s and keeps the prior mapping bytes', async (_case, agent, model) => {
    const file = path.join(dir, 'agent-models.json');
    const prior = Buffer.from('{"agents": {"code": {"model": "haiku"}}, "version": 1}\n');
    await fs.writeFile(file, prior);

    const result = await saveAgentMapping(dir, { version: 1, agents: { [agent]: { model, provider: 'kimi' } } });

    expect(result).toEqual({ ok: false, error: 'Cannot save a new model and provider mismatch.' });
    expect(await fs.readFile(file)).toEqual(prior);
  });

  it('does not create a mapping file for a new mismatched pair', async () => {
    const result = await saveAgentMapping(dir, { version: 1, agents: { code: { model: 'opus', provider: 'kimi' } } });

    expect(result).toEqual({ ok: false, error: 'Cannot save a new model and provider mismatch.' });
    await expect(fs.lstat(path.join(dir, 'agent-models.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

// ---------------------------------------------------------------------------
// resolveEffective
// ---------------------------------------------------------------------------

describe('resolveEffective', () => {
  // Shipped defaults: agent → { model, effort? } (read from source at runtime in
  // the real impl; here we use a subset for unit tests via the `shippedDefaults` parameter)
  const defaults = {
    code: { model: 'sonnet' },
    review: { model: 'opus' },
    git: { model: 'haiku' },
  };

  const makeMapping = (agents: Record<string, AgentMapping>): AgentMappingFile => ({
    version: 1,
    agents,
  });

  // Proxy OFF × claude model in mapping → use mapping model
  it('proxy OFF, claude model in mapping → uses mapping model (not dormant)', () => {
    const mapping = makeMapping({ code: { model: 'opus' } });
    const result = resolveEffective('code', mapping, defaults, false);
    expect(result.model).toBe('opus');
  });

  // Proxy OFF × GPT model in mapping → dormant → use shipped default
  it('proxy OFF, GPT model in mapping → dormant → uses shipped default', () => {
    const mapping = makeMapping({ code: { model: 'gpt-5.6-sol' } });
    const result = resolveEffective('code', mapping, defaults, false);
    expect(result.model).toBe('sonnet'); // falls back to shipped default
  });

  // Proxy ON × GPT model in mapping → materializes
  it('proxy ON, GPT model in mapping → uses GPT model', () => {
    const mapping = makeMapping({ code: { model: 'gpt-5.6-sol' } });
    const result = resolveEffective('code', mapping, defaults, true);
    expect(result.model).toBe('gpt-5.6-sol');
  });

  // Proxy ON × claude model in mapping → uses mapping model
  it('proxy ON, claude model in mapping → uses mapping model', () => {
    const mapping = makeMapping({ review: { model: 'haiku' } });
    const result = resolveEffective('review', mapping, defaults, true);
    expect(result.model).toBe('haiku');
  });

  // No mapping entry → use shipped default regardless of proxy
  it('no mapping entry, proxy OFF → uses shipped default', () => {
    const mapping = makeMapping({});
    const result = resolveEffective('code', mapping, defaults, false);
    expect(result.model).toBe('sonnet');
  });

  it('no mapping entry, proxy ON → uses shipped default', () => {
    const mapping = makeMapping({});
    const result = resolveEffective('code', mapping, defaults, true);
    expect(result.model).toBe('sonnet');
  });

  // Agent not in defaults → no mapping → undefined model (caller handles)
  it('agent not in defaults and no mapping → model is undefined', () => {
    const mapping = makeMapping({});
    const result = resolveEffective('unknown-agent', mapping, defaults, false);
    expect(result.model).toBeUndefined();
  });

  it('restores both shipped values when a disabled proxy cannot prove a bare pair', () => {
    const mapping = makeMapping({ code: { model: 'neon', provider: 'kimi', effort: 'low' } });
    const shipped = { model: 'sonnet', effort: 'high' } as const;
    expect(resolveEffective('code', mapping, { code: shipped }, false)).toEqual(shipped);
  });

  it('effort from mapping is returned regardless of proxy state (OFF)', () => {
    const mapping = makeMapping({ code: { model: 'sonnet', effort: 'high' } });
    const result = resolveEffective('code', mapping, defaults, false);
    expect(result.effort).toBe('high');
  });

  it('effort from mapping is returned regardless of proxy state (ON)', () => {
    const mapping = makeMapping({ code: { model: 'gpt-5.6-sol', effort: 'max' } });
    const result = resolveEffective('code', mapping, defaults, true);
    expect(result.effort).toBe('max');
  });

  // GPT model dormant (proxy OFF) but effort still applies
  it('GPT model dormant but effort still applied (proxy OFF)', () => {
    const mapping = makeMapping({ code: { model: 'gpt-5.6-sol', effort: 'low' } });
    const result = resolveEffective('code', mapping, defaults, false);
    expect(result.model).toBe('sonnet'); // dormant → fallback
    expect(result.effort).toBe('low');   // effort always applies
  });

  // No effort in mapping and none shipped → undefined
  it('no effort in mapping and none shipped → effort is undefined', () => {
    const mapping = makeMapping({ code: { model: 'opus' } });
    const result = resolveEffective('code', mapping, defaults, false);
    expect(result.effort).toBeUndefined();
  });

  describe('shipped effort (D-SHIPPED-EFFORT)', () => {
    const shipped = {
      code: { model: 'sonnet', effort: 'medium' as const },
      review: { model: 'opus' },
    };

    it('a mapping effort level wins over the shipped effort', () => {
      const mapping = makeMapping({ code: { effort: 'max' } });
      expect(resolveEffective('code', mapping, shipped, false).effort).toBe('max');
    });

    it('no mapping entry → the shipped effort applies', () => {
      expect(resolveEffective('code', makeMapping({}), shipped, false).effort).toBe('medium');
    });

    it('a mapping entry without an effort → the shipped effort applies', () => {
      const mapping = makeMapping({ code: { model: 'opus' } });
      const result = resolveEffective('code', mapping, shipped, false);
      expect(result.model).toBe('opus');
      expect(result.effort).toBe('medium');
    });

    it('a mapping inherit yields no effort and does not fall back to the shipped effort', () => {
      const mapping = makeMapping({ code: { effort: 'inherit' } });
      expect(resolveEffective('code', mapping, shipped, false).effort).toBeUndefined();
    });

    it('an agent that ships no effort stays without one', () => {
      expect(resolveEffective('review', makeMapping({}), shipped, true).effort).toBeUndefined();
    });

    it('proxy OFF with a dormant external model: shipped model, shipped effort still applies', () => {
      const mapping = makeMapping({ code: { model: 'gpt-5.6-sol' } });
      const result = resolveEffective('code', mapping, shipped, false);
      expect(result.model).toBe('sonnet');
      expect(result.effort).toBe('medium');
    });

    it('proxy state never changes the effort', () => {
      const mapping = makeMapping({ code: { model: 'gpt-5.6-sol' } });
      expect(resolveEffective('code', mapping, shipped, true).effort).toBe('medium');
    });
  });

  // D-LEARNING-MODEL-PRECEDENCE: the session-start hook lets a Curate mapping
  // decide the spawn's model by omitting model=, so the installed frontmatter is
  // what runs. With the proxy off an external mapping model is dormant, and the
  // frontmatter the reapply writes must be the shipped Curate model.
  it('curate: a dormant external mapping resolves to the shipped Curate model while the proxy is off', () => {
    const mapping = makeMapping({ curate: { model: 'gpt-5.5' } });
    const shipped = { curate: { model: 'opus' } };

    expect(resolveEffective('curate', mapping, shipped, false).model).toBe('opus');
    expect(resolveEffective('curate', mapping, shipped, true).model).toBe('gpt-5.5');
  });
});

// ---------------------------------------------------------------------------
// countExternalMappedAgents
// ---------------------------------------------------------------------------

describe('countExternalMappedAgents', () => {
  it('counts agents with GPT model entries', () => {
    const mapping: AgentMappingFile = {
      version: 1,
      agents: {
        code: { model: 'gpt-5.6-sol' },
        review: { model: 'gpt-5.5' },
        git: { model: 'haiku' },
      },
    };
    expect(countExternalMappedAgents(mapping)).toBe(2);
  });

  it('returns 0 when no GPT entries', () => {
    const mapping: AgentMappingFile = {
      version: 1,
      agents: {
        code: { model: 'sonnet' },
      },
    };
    expect(countExternalMappedAgents(mapping)).toBe(0);
  });

  it('returns 0 for empty mapping', () => {
    const mapping: AgentMappingFile = { version: 1, agents: {} };
    expect(countExternalMappedAgents(mapping)).toBe(0);
  });

  it('entries with only effort (no model) are not counted', () => {
    const mapping: AgentMappingFile = {
      version: 1,
      agents: {
        code: { effort: 'high' },
        review: { model: 'gpt-5.6-sol' },
      },
    };
    expect(countExternalMappedAgents(mapping)).toBe(1);
  });
});

describe('countHeldAgents', () => {
  const mapping = (agents: AgentMappingFile['agents']): AgentMappingFile => ({ version: 1, agents });
  const absent = { kind: 'absent' } as const;
  const unknownCatalog = { known: false } as const;

  it.each([
    ['a saved bare pair without catalog proof', 'code', { model: 'carbon', provider: 'kimi' }, 1],
    ['a saved Gemini pair without catalog proof', 'code', { model: 'carbon', provider: 'gemini' }, 0],
    ['a qualified choice without a provider block', 'code', { model: 'devin:sol' }, 1],
    ['a worker', 'memory', { model: 'kimi:k2' }, 0],
    ['a Claude model', 'code', { model: 'sonnet' }, 0],
    ['a provider mismatch', 'code', { model: 'kimi:k2', provider: 'codex' }, 0],
    ['a provider that is never active', 'code', { model: 'carbon', provider: 'together' }, 0],
    ['a legacy name without a catalog', 'code', { model: 'carbon' }, 0],
  ] as const)('counts held choices for %s', (_name, key, entry, expected) => {
    expect(countHeldAgents(mapping({ [key]: entry }), absent, unknownCatalog)).toBe(expected);
  });

  it.each([
    [{ kind: 'valid', map: { kimi: 'on' } }, 1],
    [{ kind: 'valid', map: { kimi: 'off' } }, 0],
    [{ kind: 'unreadable', reason: 'invalid' }, 0],
  ] as const)('uses the mode from %j', (override, expected) => {
    expect(countHeldAgents(mapping({ code: { model: 'kimi:k2' } }), override, unknownCatalog)).toBe(expected);
  });

  it('counts a legacy name only when the cache identifies one provider', () => {
    const catalog = modelCatalog([
      modelRow('kimi', 'carbon'),
      modelRow('codex', 'sol', { bareName: null, modelLine: 'codex:sol' }),
      modelRow('devin', 'sol', { bareName: null, modelLine: 'devin:sol' }),
    ]);
    expect(catalog.rows).toHaveLength(3);
    expect(countHeldAgents(mapping({ code: { model: 'carbon' } }), absent, catalog)).toBe(1);
    expect(countHeldAgents(mapping({ code: { model: 'sol' } }), absent, catalog)).toBe(0);
  });

  it.each([[998, 998], [1000, 999], [1024, 999]])('counts %i saved choices as %i held choices', (size, expected) => {
    const agents = Object.fromEntries(Array.from({ length: size }, (_, i) => [`agent-${i}`, { model: 'kimi:k2' }]));
    expect(countHeldAgents(mapping(agents), absent, unknownCatalog)).toBe(expected);
  });
});

describe('readHeldCount', () => {
  let dir: string;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-held-count-')); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('reads saved choices, provider modes and legacy names from disk', async () => {
    await fs.writeFile(path.join(dir, 'agent-models.json'), JSON.stringify({ version: 1, agents: {
      code: { model: 'carbon' }, review: { model: 'devin:sol' }, git: { model: 'carbon' },
    } }));
    await fs.writeFile(path.join(dir, OVERRIDE_FILE), JSON.stringify({ version: 1, providers: { devin: 'off' } }), { mode: 0o600 });
    const cacheDir = modelCacheDir(dir);
    await writeCache(cacheDir, `external-models-v2-${PINNED_RELAY_VERSION}`,
      JSON.stringify(modelPayload([modelRow('kimi', 'carbon')])), 60_000);
    expect(await readHeldCount(dir)).toBe(2);
  });

  it('does not count a provider that the routing config turns off', async () => {
    await fs.writeFile(path.join(dir, 'agent-models.json'), JSON.stringify({ version: 1, agents: {
      code: { model: 'devin:swe' }, review: { model: 'kimi:k2' },
    } }));
    await fs.writeFile(path.join(dir, 'proxy-routing.json'), '{"providers":{"devin":{"enabled":false}}}');
    expect(await readHeldCount(dir)).toBe(1);
  });

  it('returns zero for a malformed mapping file', async () => {
    await fs.writeFile(path.join(dir, 'agent-models.json'), '{"agents":{"code":{"model":"kimi:k2"}}');
    expect(await readHeldCount(dir)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// reapplyAgentMapping — integration-style test using temp directories
// ---------------------------------------------------------------------------

describe('reapplyAgentMapping', async () => {
  // Read shipped defaults live from source at test init time (TEST-7 fix).
  // Avoids brittle hardcoding that breaks when model-strategy changes agent files.
  const defaults = await loadShippedAgentDefaults();
  const codeShippedDefault = defaults['code']?.model ?? 'sonnet';
  const reviewShippedDefault = defaults['review']?.model ?? 'opus';
  // D-SHIPPED-EFFORT: an agent that ships an effort keeps it across a reapply, so the
  // shipped-default frontmatter of `code` carries that effort line when it ships one.
  const codeShippedEffortLine = defaults['code']?.effort === undefined ? '' : `effort: ${defaults['code'].effort}\n`;
  const codeShippedFrontmatter = `---\nname: Code\nmodel: ${codeShippedDefault}\n${codeShippedEffortLine}---\n\nbody\n`;

  let tmpInstallDir: string;
  let tmpDevflowDir: string;

  beforeEach(async () => {
    tmpInstallDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-agents-install-'));
    tmpDevflowDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-state-'));
  });

  afterEach(async () => {
    await fs.rm(tmpInstallDir, { recursive: true, force: true });
    await fs.rm(tmpDevflowDir, { recursive: true, force: true });
  });

  it('applies model to an installed agent file', async () => {

    // Create a minimal fake installed agent file
    const agentContent = '---\nname: Code\nmodel: sonnet\n---\n\nbody\n';
    await fs.writeFile(path.join(tmpInstallDir, 'code.md'), agentContent, 'utf-8');

    // Mapping: set coder to opus
    const mapping: AgentMappingFile = {
      version: 1,
      agents: { code: { model: 'opus' } },
    };
    await saveAgentMapping(tmpDevflowDir, mapping);

    const result = await reapplyAgentMapping({
      installDir: tmpInstallDir,
      devflowDir: tmpDevflowDir,
      proxyEnabled: false,
    });

    expect(result.updated).toContain('code');
    const updated = await fs.readFile(path.join(tmpInstallDir, 'code.md'), 'utf-8');
    expect(updated).toContain('model: opus');
  });

  it('idempotency: second pass reports all unchanged', async () => {

    const agentContent = '---\nname: Code\nmodel: sonnet\n---\n\nbody\n';
    await fs.writeFile(path.join(tmpInstallDir, 'code.md'), agentContent, 'utf-8');

    const mapping: AgentMappingFile = {
      version: 1,
      agents: { code: { model: 'opus' } },
    };
    await saveAgentMapping(tmpDevflowDir, mapping);

    // First pass
    await reapplyAgentMapping({
      installDir: tmpInstallDir,
      devflowDir: tmpDevflowDir,
      proxyEnabled: false,
    });

    // Second pass — all unchanged
    const second = await reapplyAgentMapping({
      installDir: tmpInstallDir,
      devflowDir: tmpDevflowDir,
      proxyEnabled: false,
    });
    expect(second.updated).toHaveLength(0);
    expect(second.unchanged.length).toBeGreaterThan(0);
  });

  it('GPT model stays dormant (proxy OFF) — installed file keeps shipped default', async () => {

    const agentContent = '---\nname: Code\nmodel: sonnet\n---\n\nbody\n';
    await fs.writeFile(path.join(tmpInstallDir, 'code.md'), agentContent, 'utf-8');

    const mapping: AgentMappingFile = {
      version: 1,
      agents: { code: { model: 'gpt-5.6-sol' } },
    };
    await saveAgentMapping(tmpDevflowDir, mapping);

    await reapplyAgentMapping({
      installDir: tmpInstallDir,
      devflowDir: tmpDevflowDir,
      proxyEnabled: false, // proxy OFF → GPT model dormant
    });

    // Installed file should have shipped default, not GPT model
    const content = await fs.readFile(path.join(tmpInstallDir, 'code.md'), 'utf-8');
    expect(content).not.toContain('gpt-');
    expect(content).toContain(`model: ${codeShippedDefault}`); // shipped default (read live)
  });

  async function seedProvider(state: 'signed_in' | 'signed_out' | 'unknown' | 'not_checked', age = 0, id: 'kimi' | 'devin' = 'kimi') {
    await fs.writeFile(path.join(tmpDevflowDir, 'proxy.json'), '{"enabled":true,"port":49123}');
    await fs.writeFile(path.join(tmpDevflowDir, 'proxy-routing.json'), JSON.stringify({ providers: { [id]: {} } }));
    await fs.writeFile(path.join(tmpDevflowDir, PROVIDER_STATE_FILE), JSON.stringify({
      schema: 1, relayCapable: true, resultAt: Date.now() - age, checkStatus: 'ok', pendingSince: null,
      providers: [{ id, state, expiresAt: null, renewable: false, active: true }],
    }), { mode: 0o600 });
  }

  const reapplyOpts = () => ({ installDir: tmpInstallDir, devflowDir: tmpDevflowDir, proxyEnabled: true });

  it('reports the lock path and code when it cannot reapply saved models', async () => {
    const lock = path.join(tmpDevflowDir, locks.PROXY_UPDATE_LOCK_NAME);
    const failure = { ok: false, error: 'refused', path: lock, code: 'EPERM' } as const;
    const takeLock = vi.spyOn(locks, 'withProxyUpdateLock').mockResolvedValueOnce(failure);
    try {
      const result = await reapplyAgentMapping(reapplyOpts());
      expect(result.warnings.join('\n')).toContain(`"${lock}" (EPERM)`);
      expect(result.updated).toEqual([]);
    } finally {
      takeLock.mockRestore();
    }
  });
  const codeFile = () => path.join(tmpInstallDir, 'code.md');
  const savedFile = () => path.join(tmpDevflowDir, 'agent-models.json');
  const externalModel = 'kimi:k2.5';
  const routed = () => codeShippedFrontmatter.replace(`model: ${codeShippedDefault}`, `model: ${externalModel}`);

  it.each([['confirmed', true, true], ['unconfirmed', true, false], ['proxy off', false, true]] as const)
    ('writes the correct model for a %s fallback and keeps its effort', async (_case, enabled, confirmed) => {
      const primary = 'claude-opus-4-7';
      const named = 'devflow-opus-4-7-12345678';
      await fs.writeFile(path.join(tmpDevflowDir, 'proxy.json'), JSON.stringify({ enabled }));
      await fs.writeFile(codeFile(), codeShippedFrontmatter);
      await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { code: { model: primary, fallback: ['sol'], effort: 'high' } } });
      const options = { ...reapplyOpts(), agentGate: () => 'keep' as const,
        namedSources: new Map(confirmed ? [['code', named]] : []) };
      const result = await withProxyUpdateLock(tmpDevflowDir, { wait: 'none' }, handle => reapplyAgentMappingLocked(handle, options));
      expect(result).toMatchObject({ ok: true, value: { updatedModel: ['code'] } });
      const content = await fs.readFile(codeFile(), 'utf8');
      expect(content).toContain(`model: ${enabled && confirmed ? named : primary}\n`);
      expect(content).not.toMatch(/^provider:/m);
      expect(content).toContain('effort: high\n');
      expect(await fs.readFile(savedFile(), 'utf8')).not.toContain(named);
    });

  it('protects all slots but still identifies other installed uses after an uncertain read', async () => {
    const source = 'devflow-sonnet-4-5-8893995c';
    const sources = new Set([source, 'devflow-other']);
    const agents = ['code', 'review'];
    for (const installed of agents) {
      for (const agent of agents) {
        const text = agent === installed ? `---\nmodel: ${source}\n---\n` : 'no model';
        await fs.writeFile(path.join(tmpInstallDir, `${agent}.md`), text);
      }
      const uses = readInstalledFallbackUses(tmpInstallDir, sources);
      expect(uses.installedSources).toEqual(sources);
      expect(uses.installedAgentSources).toEqual(new Map([[installed, source]]));
    }
  });

  it('rereads the disabled flag instead of restoring a saved model from stale caller state', async () => {
    await seedProvider('signed_in');
    await fs.writeFile(path.join(tmpDevflowDir, 'proxy.json'), '{"enabled":false}');
    await fs.writeFile(codeFile(), codeShippedFrontmatter);
    await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { code: { model: externalModel } } });
    await reapplyAgentMapping(reapplyOpts());
    expect(await fs.readFile(codeFile(), 'utf8')).toBe(codeShippedFrontmatter);
  });

  it('reports a busy lock and makes no agent write', async () => {
    await fs.mkdir(path.join(tmpDevflowDir, '.proxy-update.lock'));
    await fs.writeFile(path.join(tmpDevflowDir, '.proxy-update.lock', 'holder'), 'invalid');
    await fs.writeFile(codeFile(), codeShippedFrontmatter);
    await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { code: { model: 'haiku' } } });
    const result = await reapplyAgentMapping(reapplyOpts());
    expect(result.failed).toEqual(['Devflow cannot verify the update lock. No change was made.']);
    expect(await fs.readFile(codeFile(), 'utf8')).toBe(codeShippedFrontmatter);
  });

  it.each(['signed_out', 'unknown', 'stale', 'invalid'] as const)('keeps an installed line with %s evidence', async state => {
    await seedProvider(state === 'stale' || state === 'invalid' ? 'signed_in' : state, state === 'stale' ? PROVIDER_STATE_MAX_AGE_MS : 0);
    if (state === 'invalid') await fs.writeFile(path.join(tmpDevflowDir, PROVIDER_STATE_FILE), '{');
    await fs.writeFile(codeFile(), routed());
    await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { code: { model: externalModel } } });
    expect((await reapplyAgentMapping(reapplyOpts())).updatedModel).toEqual([]);
    expect(await fs.readFile(codeFile(), 'utf8')).toBe(routed());
  });

  it.each(['unknown', 'not_checked'] as const)('does not restore a model from %s evidence', async state => {
    await seedProvider(state);
    await fs.writeFile(codeFile(), codeShippedFrontmatter);
    await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { code: { model: externalModel } } });
    await reapplyAgentMapping(reapplyOpts());
    expect(await fs.readFile(codeFile(), 'utf8')).toBe(codeShippedFrontmatter);
  });

  it.each(['unknown', 'stale'] as const)('hides Codex families, preserves an installed line, and skips new promotion with %s evidence', async evidence => {
    const model = 'gpt-5.6-sol';
    const catalog = modelCatalog([modelRow('codex', 'sol', { resolvedId: model })]);
    const original = Buffer.from(codeShippedFrontmatter.replace(`model: ${codeShippedDefault}`, 'model:   sol'));
    const reviewFile = path.join(tmpInstallDir, 'review.md');
    const review = `---\nname: Review\nmodel: ${reviewShippedDefault}\n---\n`;
    await fs.writeFile(path.join(tmpDevflowDir, 'proxy.json'), '{"enabled":true,"port":49123}');
    await fs.writeFile(path.join(tmpDevflowDir, PROVIDER_STATE_FILE), JSON.stringify({
      schema: 1, relayCapable: true, resultAt: Date.now() - (evidence === 'stale' ? PROVIDER_STATE_MAX_AGE_MS : 0),
      checkStatus: 'ok', pendingSince: null,
      providers: [{ id: 'codex', state: evidence === 'stale' ? 'signed_in' : 'unknown', expiresAt: null, renewable: false, active: true }],
    }), { mode: 0o600 });
    await fs.writeFile(codeFile(), original);
    await fs.writeFile(reviewFile, review);
    expect(await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { code: { model }, review: { model } } })).toMatchObject({ ok: true });

    const view = await readProviderView(tmpDevflowDir);
    const result = await withProxyUpdateLock(tmpDevflowDir, { wait: 'none' }, handle =>
      reapplyAgentMappingLocked(handle, { ...reapplyOpts(), currentRelayCapable: true, catalog }));

    expect(buildPickerAxes(catalog, new Set(['codex'])).models.get('codex')).toContain('sol');
    expect(buildPickerAxes(catalog, view.usable).providers).toEqual(['claude']);
    expect(result).toMatchObject({ ok: true, value: { failed: [], updatedModel: [] } });
    expect(await fs.readFile(codeFile())).toEqual(original);
    expect(await fs.readFile(reviewFile, 'utf8')).toContain(`\nmodel: ${reviewShippedDefault}\n`);
  });

  it('keeps the model bytes with a keep gate and changes only effort', async () => {
    const original = routed().replace('model: ', 'model:   ');
    await seedProvider('unknown');
    await fs.writeFile(codeFile(), original);
    await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { code: { model: externalModel, effort: 'low' } } });
    const result = await withProxyUpdateLock(tmpDevflowDir, { wait: 'none' }, handle =>
      reapplyAgentMappingLocked(handle, { ...reapplyOpts(), agentGate: () => 'keep', linkPolicy: 'skip' }));
    expect(result).toMatchObject({ ok: true, value: { updated: ['code'], updatedModel: [] } });
    expect(await fs.readFile(codeFile(), 'utf8')).toContain(`model:   ${externalModel}\neffort: low`);
  });

  it('only applies mappings to direct children of the agent folder', async () => {
    const name = 'subfolder/example';
    await fs.mkdir(path.join(tmpInstallDir, 'subfolder'));
    const nested = path.join(tmpInstallDir, `${name}.md`);
    await fs.writeFile(nested, codeShippedFrontmatter);
    await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { [name]: { model: 'haiku' } } });
    const result = await reapplyAgentMapping(reapplyOpts());
    expect(result.skippedMissing).toContain(name);
    expect(await fs.readFile(nested, 'utf8')).toBe(codeShippedFrontmatter);
  });

  it('leaves a linked agent and its target alone in the refresh', async () => {
    await seedProvider('signed_out');
    const target = path.join(tmpInstallDir, 'target');
    await fs.writeFile(target, routed());
    await fs.symlink(target, codeFile());
    await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { code: { model: externalModel } } });
    const result = await withProxyUpdateLock(tmpDevflowDir, { wait: 'none' }, handle =>
      reapplyAgentMappingLocked(handle, { ...reapplyOpts(), linkPolicy: 'skip', agentGate: () => 'default' }));
    expect(result).toMatchObject({ ok: true, value: { updated: [], warnings: [expect.stringContaining('link')] } });
    expect(await fs.readlink(codeFile())).toBe(target);
    expect(await fs.readFile(target, 'utf8')).toBe(routed());
  });

  it('keeps a bare name with a cold catalog even if qualified names can fall back', async () => {
    await seedProvider('signed_out');
    const bare = routed().replace(externalModel, 'unknown-bare');
    await fs.writeFile(codeFile(), bare);
    await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { code: { model: 'unknown-bare' } } });
    await reapplyAgentMapping(reapplyOpts());
    expect(await fs.readFile(codeFile(), 'utf8')).toBe(bare);
  });

  it('keeps a bare saved model inactive with a cold catalog', async () => {

    const agentContent = '---\nname: Code\nmodel: sonnet\n---\n\nbody\n';
    await fs.writeFile(path.join(tmpInstallDir, 'code.md'), agentContent, 'utf-8');

    const mapping: AgentMappingFile = {
      version: 1,
      agents: { code: { model: 'gpt-5.6-sol' } },
    };
    await saveAgentMapping(tmpDevflowDir, mapping);

    await reapplyAgentMapping({
      installDir: tmpInstallDir,
      devflowDir: tmpDevflowDir,
      proxyEnabled: true,
    });

    const content = await fs.readFile(path.join(tmpInstallDir, 'code.md'), 'utf-8');
    expect(content).toContain('model: sonnet');
  });

  it('applies and carries a qualified model with the proxy on and restores the shipped model with it off', async () => {
    const model = 'devin:opus';
    const agentPath = path.join(tmpInstallDir, 'code.md');
    const mappingPath = path.join(tmpDevflowDir, 'agent-models.json');
    const dirs = { installDir: tmpInstallDir, devflowDir: tmpDevflowDir };
    await fs.writeFile(agentPath, codeShippedFrontmatter);
    await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { code: { model, provider: 'devin' } } });
    const saved = await fs.readFile(mappingPath);

    await seedProvider('signed_in', 0, 'devin');
    const proof = vi.spyOn(relayIdentity, 'verifyRelayIdentity').mockResolvedValue({ ok: true,
      value: { version: '0.14.0', relayClass: 'capable', nonce: 'a'.repeat(32), pid: 1 } });
    try { await reapplyAgentMapping({ ...dirs, proxyEnabled: true }); }
    finally { proof.mockRestore(); }
    const applied = await fs.readFile(agentPath, 'utf-8');
    const variant = codeShippedFrontmatter.replace('body', 'variant body');
    expect(applied).toContain(`model: ${model}\nprovider: devin\n`);
    expect(carryAgentOverrides(variant, applied)).toBe(variant.replace(codeShippedDefault, `${model}\nprovider: devin`));

    await reapplyAgentMapping({ ...dirs, proxyEnabled: false });
    expect(await fs.readFile(agentPath, 'utf-8')).toBe(codeShippedFrontmatter);
    expect(await fs.readFile(mappingPath)).toEqual(saved);
  });

  // D-CURSOR-ROUTE-GONE: The relay now reads a saved Grok version of the old route as Grok, which is another company.
  it.each([
    { model: 'grok', provider: 'cursor', effort: 'low' },
    { model: 'composer', provider: 'cursor', effort: 'low' },
    { model: 'cursor:grok-4.7-high', provider: 'cursor', effort: 'low' },
    { model: 'cursor:grok-4.7-high', effort: 'low' },
    { model: 'grok', effort: 'low' },
  ] as const)('restores the shipped model for a saved Cursor row when Grok is offered %j', async entry => {
    const dir = tmpDevflowDir;
    const file = path.join(dir, 'agent-models.json');
    const saved = JSON.stringify({ version: 1, agents: { code: entry } });
    const paired = 'provider' in entry;
    await fs.writeFile(path.join(dir, 'proxy.json'), '{"version":1,"enabled":true,"port":49152}');
    await fs.writeFile(file, saved);
    await fs.writeFile(codeFile(), `---\nname: Code\nmodel: ${entry.model}\n${paired ? 'provider: cursor\n' : ''}effort: low\n---\n\nbody\n`);
    const result = await withProxyUpdateLock(dir, { wait: 'none' }, handle =>
      reapplyAgentMappingLocked(handle, { ...reapplyOpts(), catalog: modelCatalog([modelRow('grok', 'grok')]),
        relayVersion: PINNED_RELAY_VERSION, currentRelayCapable: true,
        view: buildProviderView(true, { kind: 'absent' }, new Set(['grok']), { kind: 'reader', snapshot: { kind: 'absent' } }, Date.now()) }));
    expect(result).toMatchObject({ ok: true, value: { updatedModel: ['code'], failed: [] } });
    const content = await fs.readFile(codeFile(), 'utf8');
    expect(content).toContain(`\nmodel: ${codeShippedDefault}\n`);
    expect(content).not.toContain('provider:');
    expect(await fs.readFile(file, 'utf8')).toBe(saved);
  });

  it.each([
    { model: 'carbon', provider: 'gemini', effort: 'low' },
    { model: 'gemini:carbon', effort: 'low' },
    { model: 'carbon', effort: 'low' },
  ] as const)('restores the shipped model for a saved Gemini row %j', async entry => {
    const dir = tmpDevflowDir;
    const file = path.join(dir, 'agent-models.json');
    const saved = JSON.stringify({ version: 1, agents: { code: entry } });
    const qualified = entry.model.startsWith('gemini:');
    const paired = 'provider' in entry;
    const catalog = qualified || paired ? { known: false } as const : modelCatalog([modelRow('gemini', 'carbon')]);
    await fs.writeFile(path.join(dir, 'proxy.json'), '{"version":1,"enabled":true,"port":49152}');
    await fs.writeFile(file, saved);
    await fs.writeFile(codeFile(), `---\nname: Code\nmodel: ${entry.model}\n${paired ? 'provider: gemini\n' : ''}effort: low\n---\n\nbody\n`);
    const result = await withProxyUpdateLock(dir, { wait: 'none' }, handle =>
      reapplyAgentMappingLocked(handle, { ...reapplyOpts(), catalog, currentRelayCapable: false,
        view: buildProviderView(true, { kind: 'absent' }, new Set(['gemini']), { kind: 'reader', snapshot: { kind: 'absent' } }, Date.now()) }));
    const effort = paired ? codeShippedEffortLine : 'effort: low\n';
    expect(result).toMatchObject({ ok: true, value: { updatedModel: ['code'], failed: [] } });
    expect(await fs.readFile(codeFile(), 'utf8')).toBe(`---\nname: Code\nmodel: ${codeShippedDefault}\n${effort}---\n\nbody\n`);
    expect(await fs.readFile(file, 'utf8')).toBe(saved);
  });

  it.each([
    ['devin:opus', 'codex'], ['opus', 'kimi'], ['carbon', 'devin'],
  ])('defaults on a mismatch: %s with %s', async (model, provider) => {
    await seedProvider('signed_in');
    const file = path.join(tmpDevflowDir, 'agent-models.json');
    const saved = JSON.stringify({ version: 1, agents: { code: { model, provider, effort: 'low' } } });
    await fs.writeFile(file, saved);
    await fs.writeFile(codeFile(), routed());
    const result = await withProxyUpdateLock(tmpDevflowDir, { wait: 'none' }, handle =>
      reapplyAgentMappingLocked(handle, { ...reapplyOpts(), agentGate: () => 'external',
        namedSources: new Map([['code', 'devflow-sonnet-test']]),
        catalog: modelCatalog([modelRow('gemini', 'carbon')]), relayVersion: PINNED_RELAY_VERSION }));
    expect(result).toMatchObject({ ok: true, value: { warnings: [expect.stringContaining('mismatch')] } });
    if (result.ok) expect(result.value.warnings[0]).toContain(`"${model}"`);
    if (result.ok) expect(result.value.warnings[0]).toContain(`"${provider}"`);
    expect(await fs.readFile(codeFile(), 'utf8')).toBe(codeShippedFrontmatter);
    expect(await fs.readFile(file, 'utf8')).toBe(saved);
  });

  it.each(['cold', 'stale', 'changed', 'missing', 'warm'] as const)('checks bare ownership with a %s catalog', async mode => {
    await seedProvider('signed_in');
    const original = routed().replace(`model: ${externalModel}`, 'model: other\nprovider: kimi');
    await fs.writeFile(codeFile(), original);
    const file = path.join(tmpDevflowDir, 'agent-models.json');
    const saved = JSON.stringify({ version: 1, agents: { code: { model: 'neon', provider: 'kimi', effort: 'low' } } });
    await fs.writeFile(file, saved);
    const warm = modelCatalog([modelRow('kimi', mode === 'missing' ? 'carbon' : 'neon')]);
    const result = await withProxyUpdateLock(tmpDevflowDir, { wait: 'none' }, handle =>
      reapplyAgentMappingLocked(handle, { ...reapplyOpts(), agentGate: () => 'external',
        catalog: mode === 'cold' ? { known: false } : { ...warm, source: mode === 'stale' ? 'stale-cache' : 'cache' },
        relayVersion: mode === 'changed' ? '0.20.0' : PINNED_RELAY_VERSION }));
    const proved = mode === 'warm' || mode === 'stale';
    expect(result).toMatchObject({ ok: true, value: { updatedModel: proved || mode === 'missing' ? ['code'] : [] } });
    const content = await fs.readFile(codeFile(), 'utf8');
    if (proved) expect(content).toContain('model: neon\nprovider: kimi\n');
    else if (mode === 'missing') expect(content).toBe(codeShippedFrontmatter);
    else expect(content).toBe(original);
    await revertExternalAgents(reapplyOpts());
    expect(await fs.readFile(codeFile(), 'utf8')).toContain(`model: ${codeShippedDefault}\n`);
    expect(await fs.readFile(codeFile(), 'utf8')).not.toContain('provider:');
    expect(await fs.readFile(file, 'utf8')).toBe(saved);
  });

  it.each(['live', 'none', 'other relay', 'old list', 'proved', 'proxy off'] as const)('asks the relay for its list only if a saved choice needs it: %s', async mode => {
    await seedProvider('signed_in');
    if (mode === 'proxy off') await fs.writeFile(path.join(tmpDevflowDir, 'proxy.json'), '{"enabled":false}');
    const original = routed().replace(`model: ${externalModel}`, 'model: other\nprovider: kimi');
    await fs.writeFile(codeFile(), original);
    await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { code: { model: 'neon', provider: 'kimi' } } });
    const current = modelCatalog([modelRow('kimi', 'neon')]);
    const cached = mode === 'proved' || mode === 'old list';
    if (cached) {
      await writeCache(modelCacheDir(tmpDevflowDir), `external-models-v2-${PINNED_RELAY_VERSION}`, JSON.stringify(modelPayload([modelRow('kimi', 'neon')])),
        86_400_000, Date.now() - (mode === 'old list' ? 30 * 86_400_000 : 0));
    }
    const discoverCatalog = vi.fn(async () => mode === 'none' ? { known: false } as const
      : { ...current, source: 'live', subswitchVersion: mode === 'other relay' ? '0.14.0' : PINNED_RELAY_VERSION } as const);
    await withProxyUpdateLock(tmpDevflowDir, { wait: 'none' }, handle => reapplyAgentMappingLocked(handle,
      { ...reapplyOpts(), discoverCatalog, relayVersion: PINNED_RELAY_VERSION, currentRelayCapable: true }));
    expect(discoverCatalog).toHaveBeenCalledTimes(cached || mode === 'proxy off' ? 0 : 1);
    const content = await fs.readFile(codeFile(), 'utf8');
    if (mode === 'live' || cached) expect(content).toContain('model: neon\nprovider: kimi\n');
    else if (mode === 'proxy off') expect(content).toContain(`model: ${codeShippedDefault}\n`);
    else expect(content).toBe(original);
  });

  it('preserves the bytes of an untouched rejected row on a second row save', async () => {
    const file = path.join(tmpDevflowDir, 'agent-models.json');
    const code = { model: 'opus', provider: 'cursor', effort: 'someday', extra: { retained: true } };
    const before = `${JSON.stringify({ version: 1, agents: { code } }, null, 2)}\n`;
    await fs.writeFile(file, before);
    const read = await readAgentMapping(tmpDevflowDir);
    expect(read).toMatchObject({ ok: true, value: { agents: { code: { model: 'opus', provider: 'cursor' } } } });
    if (!read.ok) return;
    expect(await saveAgentMapping(tmpDevflowDir, { version: 1, agents: { ...read.value.agents, review: { model: 'haiku' } } })).toEqual({ ok: true, value: undefined });
    const after = await fs.readFile(file, 'utf8');
    const codeRow = (text: string) => /^    "code": \{\n[\s\S]*?^    \}/m.exec(text)?.[0];
    expect(codeRow(before)).toContain('"retained": true');
    expect(codeRow(after)).toBe(codeRow(before));
    expect(JSON.parse(after).agents).toEqual({ code, review: { model: 'haiku' } });
  });

  it('missing installed agent file → skipped silently', async () => {

    // No files in tmpInstallDir
    const mapping: AgentMappingFile = {
      version: 1,
      agents: { code: { model: 'opus' } },
    };
    await saveAgentMapping(tmpDevflowDir, mapping);

    const result = await reapplyAgentMapping({
      installDir: tmpInstallDir,
      devflowDir: tmpDevflowDir,
      proxyEnabled: false,
    });

    expect(result.skippedMissing).toContain('code');
    expect(result.updated).toHaveLength(0);
  });

  it('revertExternalAgents reverts GPT models back to shipped defaults', async () => {

    // Installed file already has GPT model applied
    const agentContent = '---\nname: Code\nmodel: gpt-5.6-sol\n---\n\nbody\n';
    await fs.writeFile(path.join(tmpInstallDir, 'code.md'), agentContent, 'utf-8');

    const mapping: AgentMappingFile = {
      version: 1,
      agents: { code: { model: 'gpt-5.6-sol' } },
    };
    await saveAgentMapping(tmpDevflowDir, mapping);

    await revertExternalAgents({
      installDir: tmpInstallDir,
      devflowDir: tmpDevflowDir,
    });

    // Coder should be back to shipped default
    const content = await fs.readFile(path.join(tmpInstallDir, 'code.md'), 'utf-8');
    expect(content).not.toContain('gpt-');
    expect(content).toContain(`model: ${codeShippedDefault}`); // shipped default (read live)
  });

  it('T5: alias-shaped AND canonical-id external entries both stay dormant when proxy is OFF', async () => {
    // Fail-safe materialization: the worst failure mode of the feature is writing an
    // external model id into an installed agent file while the proxy is OFF — every
    // request for that agent would then hard-fail (no ANTHROPIC_BASE_URL set).
    //
    // The alias-shaped case ('sol') is the real hole: canonical ids ('gpt-5.6-sol')
    // are tested elsewhere, but aliases are a NEW shape introduced by Phase D.
    //
    // Proof method: seed both shapes, call reapplyAgentMapping({proxyEnabled:false}),
    // assert installed files contain shipped defaults — no mocking of isDormantExternalModel
    // or isClaudeModelName (mocking the predicate would test our assumption,
    // not the production guard).

    const mapping: AgentMappingFile = {
      version: 1,
      agents: {
        code: { model: 'sol' },          // alias-shaped — previously untested on reapply path
        review: { model: 'gpt-5.6-sol' }, // canonical-id — also covered here for completeness
      },
    };
    await saveAgentMapping(tmpDevflowDir, mapping);

    // Installed files start at their shipped defaults
    await fs.writeFile(
      path.join(tmpInstallDir, 'code.md'),
      `---\nname: Code\nmodel: ${codeShippedDefault}\n---\n\nbody\n`,
      'utf-8',
    );
    await fs.writeFile(
      path.join(tmpInstallDir, 'review.md'),
      `---\nname: Review\nmodel: ${reviewShippedDefault}\n---\n\nbody\n`,
      'utf-8',
    );

    await reapplyAgentMapping({
      installDir: tmpInstallDir,
      devflowDir: tmpDevflowDir,
      proxyEnabled: false,  // proxy OFF → both external entries must stay dormant
    });

    const codeFile = await fs.readFile(path.join(tmpInstallDir, 'code.md'), 'utf-8');
    // Neither the alias nor the canonical id may appear in the installed file
    expect(codeFile).not.toMatch(/model:\s*(sol|gpt-)/);
    expect(codeFile).toContain(`model: ${codeShippedDefault}`);

    const reviewFile = await fs.readFile(path.join(tmpInstallDir, 'review.md'), 'utf-8');
    expect(reviewFile).not.toMatch(/model:\s*(sol|gpt-)/);
    expect(reviewFile).toContain(`model: ${reviewShippedDefault}`);
  });

  it('AC-S1: hostile model name in mapping is rejected — installed file stays at the shipped default, warning emitted', async () => {
    // readAgentMapping drops a mapping entry whose model name is invalid, so the agent has
    // no mapping and reapply resolves its shipped default (D-SHIPPED-EFFORT: shipped model
    // AND shipped effort). The hostile value is never written, and an installed file that
    // already holds the shipped default stays byte-identical. A warning must name
    // 'invalid-model'.

    // Hostile mapping: model name containing a newline (YAML injection attempt)
    const mapping: AgentMappingFile = {
      version: 1,
      agents: {
        code: { model: 'gpt\ntools:\n  - bash' },
      },
    };
    await saveAgentMapping(tmpDevflowDir, mapping);

    const codePath = path.join(tmpInstallDir, 'code.md');
    await fs.writeFile(codePath, codeShippedFrontmatter, 'utf-8');

    const warnings: string[] = [];
    await reapplyAgentMapping({
      installDir: tmpInstallDir,
      devflowDir: tmpDevflowDir,
      proxyEnabled: true, // proxy ON so dormancy doesn't suppress the write attempt
      onWarning: (msg) => warnings.push(msg),
    });

    // File must be byte-identical to before (the rejected entry changed nothing)
    const afterContent = await fs.readFile(codePath, 'utf-8');
    expect(afterContent).toBe(codeShippedFrontmatter);

    // A warning naming 'invalid-model' must have been emitted
    expect(warnings.some(w => w.includes('invalid-model'))).toBe(true);
  });

  it('AC-S1: a rejected mapping entry means the shipped default — a file without the shipped effort converges to it', async () => {
    // The dropped entry leaves `code` with no mapping, so reapply writes what devflow ships
    // for it (model and effort), and still injects nothing from the hostile value.
    const mapping: AgentMappingFile = {
      version: 1,
      agents: {
        code: { model: 'gpt\ntools:\n  - bash' },
      },
    };
    await saveAgentMapping(tmpDevflowDir, mapping);

    const codePath = path.join(tmpInstallDir, 'code.md');
    await fs.writeFile(codePath, `---\nname: Code\nmodel: ${codeShippedDefault}\n---\n\nbody\n`, 'utf-8');

    await reapplyAgentMapping({
      installDir: tmpInstallDir,
      devflowDir: tmpDevflowDir,
      proxyEnabled: true,
    });

    const afterContent = await fs.readFile(codePath, 'utf-8');
    expect(afterContent).toBe(codeShippedFrontmatter);
    expect(afterContent).not.toContain('tools:');
  });

  it('A3: path-traversal mapping key is warned and skipped — containment guard', async () => {
    // A corrupted or adversarial agent-models.json may contain a key like
    // '../../evil' that would resolve outside opts.installDir. The guard must
    // emit a warning and skip, never reading or writing outside the install dir.

    const traversalKey = '../../a3-traversal-sentinel';
    const mapping: AgentMappingFile = {
      version: 1,
      agents: { [traversalKey]: { model: 'opus' } },
    };
    await saveAgentMapping(tmpDevflowDir, mapping);

    const warnings: string[] = [];
    const result = await reapplyAgentMapping({
      installDir: tmpInstallDir,
      devflowDir: tmpDevflowDir,
      proxyEnabled: false,
      onWarning: (msg) => warnings.push(msg),
    });

    // The traversal key must be in skippedMissing (containment guard fires before readFile).
    expect(result.skippedMissing).toContain(traversalKey);
    // A warning mentioning the traversal key must have been emitted.
    expect(warnings.some(w => w.includes(traversalKey))).toBe(true);
    // The warning must mention the containment guard, not a generic message.
    expect(warnings.some(w => w.includes('containment guard') || w.includes('resolves outside'))).toBe(true);
  });

  it('F13: traversal key whose TARGET EXISTS outside installDir is still blocked by the containment guard', async () => {
    // The guard must block based on the resolved path, not on ENOENT from the target.
    // Create a sentinel file OUTSIDE the install dir — the guard must fire (not ENOENT)
    // and the file must remain byte-identical (never touched).
    const sentinelName = 'f13-traversal-target-exists';
    const sentinelPath = path.join(tmpDevflowDir, sentinelName);
    const originalContent = '# sentinel — must not be modified\n';
    await fs.writeFile(sentinelPath, originalContent, 'utf-8');

    // The traversal key resolves the sentinel through the install dir
    const traversalKey = `../../${path.relative(path.dirname(tmpInstallDir), tmpDevflowDir)}/${sentinelName}`;
    const mapping: AgentMappingFile = {
      version: 1,
      agents: { [traversalKey]: { model: 'opus' } },
    };
    await saveAgentMapping(tmpDevflowDir, mapping);

    const warnings: string[] = [];
    await reapplyAgentMapping({
      installDir: tmpInstallDir,
      devflowDir: tmpDevflowDir,
      proxyEnabled: false,
      onWarning: (msg) => warnings.push(msg),
    });

    // The sentinel file outside installDir must remain byte-identical (guard blocked it).
    const afterContent = await fs.readFile(sentinelPath, 'utf-8');
    expect(afterContent).toBe(originalContent);

    // A containment-guard warning must have fired (not ENOENT — the file exists).
    expect(warnings.some(w => w.includes('containment guard') || w.includes('resolves outside'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// readInstalledAgentNames
// ---------------------------------------------------------------------------

describe('readInstalledAgentNames', () => {
  let tmpInstall: string;

  beforeEach(async () => {
    tmpInstall = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-riq-'));
  });

  afterEach(async () => {
    await fs.rm(tmpInstall, { recursive: true, force: true });
  });

  it('returns empty set when directory does not exist (ENOENT)', async () => {
    const missing = path.join(tmpInstall, 'nonexistent');
    const result = await readInstalledAgentNames(missing);
    expect(result.size).toBe(0);
  });

  it('returns empty set when path is a file, not a directory (ENOTDIR)', async () => {
    // Place a regular file at the target path; readdir will error with ENOTDIR.
    const filePath = path.join(tmpInstall, 'not-a-dir');
    await fs.writeFile(filePath, 'I am a file', 'utf-8');
    const result = await readInstalledAgentNames(filePath);
    expect(result.size).toBe(0);
  });

  it.each(['---\nmodel: "devflow-old"\n---\n', '---\nmodel: devflow-old\n'])('protects retired slots when the installed model is uncertain', async content => {
    const sources = new Set(['devflow-old']);
    await fs.writeFile(path.join(tmpInstall, 'custom.md'), content);
    expect(readInstalledFallbackSources(tmpInstall, sources)).toEqual(sources);
  });

  it('protects every fallback source when the install path is a file', async () => {
    const sources = ['devflow-one', 'devflow-two'];
    const filePath = path.join(tmpInstall, 'not-a-dir');
    await fs.writeFile(filePath, 'I am a file', 'utf-8');

    expect(readInstalledFallbackSources(filePath, new Set(sources))).toEqual(new Set(sources));
  });

  it('protects every fallback source when the install directory has 1025 unrelated entries', async () => {
    const sources = ['devflow-one', 'devflow-two'];
    expect(readInstalledFallbackSources(tmpInstall, new Set(sources))).toEqual(new Set());
    for (let index = 0; index < 1025; index++) {
      await fs.writeFile(path.join(tmpInstall, `${index}.txt`), '');
    }

    expect(readInstalledFallbackSources(tmpInstall, new Set(sources))).toEqual(new Set(sources));
  });

  it('returns names of .md files in a valid directory', async () => {
    await fs.writeFile(path.join(tmpInstall, 'code.md'), '', 'utf-8');
    await fs.writeFile(path.join(tmpInstall, 'review.md'), '', 'utf-8');
    const result = await readInstalledAgentNames(tmpInstall);
    expect(result.has('code')).toBe(true);
    expect(result.has('review')).toBe(true);
    expect(result.size).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// canonicaliseAgentKeys
// ---------------------------------------------------------------------------

/**
 * Tests for canonicaliseAgentKeys() and LEGACY_AGENT_KEYS.
 *
 * We temporarily populate LEGACY_AGENT_KEYS in each test to exercise the
 * migration logic without disturbing the shipped map or other tests.
 * Cleanup is handled by beforeEach/afterEach: clear → test body → restore.
 *
 * SCOPE LIMIT: every test below runs against a map this suite EMPTIED first and
 * then seeded with synthetic entries. Nothing here can detect that the shipped
 * 13-entry map regressed to empty. That coverage lives in GAP-6
 * ("shipped LEGACY_AGENT_KEYS integrity") in tests/agent-name-guards.test.ts,
 * which reads the map as shipped and never mutates it. Do not add
 * shipped-map assertions here — beforeEach would defeat them.
 */
describe('canonicaliseAgentKeys', () => {
  // Snapshot the shipped entries at describe-eval time so they can be
  // restored after each test. Tests that need specific entries add them
  // themselves; tests that need an empty map rely on the clear in beforeEach.
  const SHIPPED_ENTRIES: Record<string, string> = { ...LEGACY_AGENT_KEYS };

  beforeEach(() => {
    // Clear the map so each test starts from a known-empty state.
    // Tests that need entries add them in their bodies.
    for (const key of Object.keys(LEGACY_AGENT_KEYS)) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete (LEGACY_AGENT_KEYS as Record<string, string>)[key];
    }
  });

  afterEach(() => {
    // Clear any entries added by the test body, then restore shipped state.
    for (const key of Object.keys(LEGACY_AGENT_KEYS)) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete (LEGACY_AGENT_KEYS as Record<string, string>)[key];
    }
    Object.assign(LEGACY_AGENT_KEYS, SHIPPED_ENTRIES);
  });

  it('is a no-op when LEGACY_AGENT_KEYS is empty (fast path)', () => {
    const input = { coder: { model: 'sonnet' } };
    const { agents, didMutate } = canonicaliseAgentKeys(input);
    expect(didMutate).toBe(false);
    expect(agents).toBe(input); // same reference — no allocation
  });

  it('renames a legacy key to the canonical key', () => {
    (LEGACY_AGENT_KEYS as Record<string, string>)['old-coder'] = 'coder';
    const input = { 'old-coder': { model: 'sonnet' } };
    const { agents, didMutate, renamed, dropped } = canonicaliseAgentKeys(input);
    expect(didMutate).toBe(true);
    expect(Object.hasOwn(agents, 'coder')).toBe(true);
    expect(Object.hasOwn(agents, 'old-coder')).toBe(false);
    expect(agents['coder']).toEqual({ model: 'sonnet' });
    expect(renamed).toEqual(['old-coder']);
    expect(dropped).toEqual([]);
  });

  it('collision: new key already present → new wins, old dropped, no inline warn (caller surfaces via dropped array)', () => {
    // F8: The collision warning is surfaced by the caller's structured dropped-block
    // (e.g. migrations.ts) rather than via onWarning here, to avoid double-reporting
    // the same event in two different vocabularies. onWarning fires 0 times for collision.
    (LEGACY_AGENT_KEYS as Record<string, string>)['old-coder'] = 'coder';
    const input = {
      'old-coder': { model: 'haiku' }, // will be dropped
      coder: { model: 'opus' },         // already present — wins
    };
    const warnings: string[] = [];
    const { agents, didMutate, renamed, dropped } = canonicaliseAgentKeys(input, (msg) => warnings.push(msg));
    expect(didMutate).toBe(true);
    // No inline warning — collision is reported by the caller's structured dropped array.
    expect(warnings).toHaveLength(0);
    expect(agents['coder']).toEqual({ model: 'opus' }); // new wins
    expect(Object.hasOwn(agents, 'old-coder')).toBe(false);
    expect(renamed).toEqual([]);
    expect(dropped).toEqual(['old-coder']);
  });

  it('collision check uses original keys (order-independent)', () => {
    // If we have old-a → a and old-b → b, both renames happen independently
    (LEGACY_AGENT_KEYS as Record<string, string>)['old-a'] = 'a';
    (LEGACY_AGENT_KEYS as Record<string, string>)['old-b'] = 'b';
    const input = { 'old-a': { model: 'sonnet' }, 'old-b': { model: 'haiku' } };
    const { agents, didMutate } = canonicaliseAgentKeys(input);
    expect(didMutate).toBe(true);
    expect(Object.hasOwn(agents, 'a')).toBe(true);
    expect(Object.hasOwn(agents, 'b')).toBe(true);
    expect(Object.hasOwn(agents, 'old-a')).toBe(false);
    expect(Object.hasOwn(agents, 'old-b')).toBe(false);
  });

  it('is idempotent: applying twice produces identical result (concurrent-safe)', () => {
    (LEGACY_AGENT_KEYS as Record<string, string>)['old-coder'] = 'coder';
    const input = { 'old-coder': { model: 'sonnet' } };

    const first = canonicaliseAgentKeys(input);
    // After first application, old-coder is gone. Applying again on the result:
    const second = canonicaliseAgentKeys(first.agents as Record<string, unknown>);
    expect(second.didMutate).toBe(false); // no legacy keys left
    expect(second.agents['coder']).toEqual({ model: 'sonnet' });
  });

  it('skips rename when newKey === __proto__ (prototype-safety, new-key guard)', () => {
    // If LEGACY_AGENT_KEYS maps 'bad-key' → '__proto__', applying the rename would
    // set the object's prototype, not a property. The guard on newKey must catch this.
    (LEGACY_AGENT_KEYS as Record<string, string>)['bad-key'] = '__proto__';
    const input: Record<string, unknown> = {};
    // Add 'bad-key' as an own property using defineProperty (can't use object literal
    // because the key name is not special in rawAgents — it's a regular string 'bad-key').
    Object.defineProperty(input, 'bad-key', { value: { model: 'sonnet' }, enumerable: true, configurable: true, writable: true });

    const proto = Object.getPrototypeOf(input);
    const { agents, didMutate, dropped, guardDropped } = canonicaliseAgentKeys(input);
    // The rename 'bad-key' → '__proto__' is skipped, but the key is still deleted
    // (didMutate is true because the old key is removed regardless of newKey guard).
    // What matters: the prototype of the result must be unchanged.
    expect(Object.getPrototypeOf(agents)).toBe(proto);
    // __proto__ must not appear as a canonical renamed key — prototype is plain Object
    expect(Object.getPrototypeOf(agents)).toBe(Object.prototype);
    // The drop must be reported under guardDropped (pollution-guard reason), NOT under
    // dropped (which is reserved for canonical-key-collision reason).
    expect(dropped).toEqual([]);
    expect(guardDropped).toEqual(['bad-key']);
  });

  it('skips rename when oldKey === __proto__ (prototype-safety, old-key guard)', () => {
    // rawAgents with an actual own __proto__ property (not the prototype-setting form).
    // Object.defineProperty is required — the { __proto__: value } literal form sets the
    // prototype rather than creating an own property.
    (LEGACY_AGENT_KEYS as Record<string, string>)['__proto__'] = 'coder';
    const rawAgents: Record<string, unknown> = {};
    Object.defineProperty(rawAgents, '__proto__', {
      value: { model: 'sonnet' },
      enumerable: true,
      configurable: true,
      writable: true,
    });

    // Object.keys sees __proto__ as an own enumerable property here
    expect(Object.keys(rawAgents)).toContain('__proto__');

    const { agents, didMutate, dropped, guardDropped } = canonicaliseAgentKeys(rawAgents);
    // The __proto__ old-key guard must fire and report a truthful result:
    // - didMutate is true (the key was deleted from the output object)
    // - dropped is empty (prototype-guard skips are NOT collision drops)
    // - guardDropped records the skipped key under the correct category
    expect(didMutate).toBe(true);
    expect(dropped).toEqual([]);
    expect(guardDropped).toEqual(['__proto__']);
    // The result prototype must be plain Object.prototype (guard must not pollute it)
    expect(Object.getPrototypeOf(agents)).toBe(Object.prototype);
    // Clean up LEGACY_AGENT_KEYS entry (afterEach also does this, but be explicit)
    delete (LEGACY_AGENT_KEYS as Record<string, string>)['__proto__'];
  });

  it('handles empty input object', () => {
    (LEGACY_AGENT_KEYS as Record<string, string>)['old-coder'] = 'coder';
    const { agents, didMutate } = canonicaliseAgentKeys({});
    expect(didMutate).toBe(false);
    expect(agents).toEqual({});
  });

  it('LEGACY_AGENT_KEYS is prototype-null (Object.create(null))', () => {
    expect(Object.getPrototypeOf(LEGACY_AGENT_KEYS)).toBeNull();
  });

  it('readAgentMapping applies canonicalisation on read (integration)', async () => {
    // Populate a legacy key mapping
    (LEGACY_AGENT_KEYS as Record<string, string>)['old-coder'] = 'coder';

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-canonical-test-'));
    try {
      // Write a file with the old key
      const raw: AgentMappingFile = {
        version: 1,
        agents: { 'old-coder': { model: 'sonnet' } } as Record<string, unknown> as Record<string, AgentMapping>,
      };
      await fs.writeFile(path.join(tmpDir, 'agent-models.json'), JSON.stringify(raw), 'utf-8');

      const result = await readAgentMapping(tmpDir);
      expect(result.ok).toBe(true);
      if (result.ok) {
        // Old key must be gone, canonical key must be present
        expect(Object.hasOwn(result.value.agents, 'coder')).toBe(true);
        expect(Object.hasOwn(result.value.agents, 'old-coder')).toBe(false);
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('readAgentMapping handles agents: [] (array must not be treated as object)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-array-agents-test-'));
    try {
      await fs.writeFile(
        path.join(tmpDir, 'agent-models.json'),
        JSON.stringify({ version: 1, agents: [] }),
        'utf-8',
      );
      const result = await readAgentMapping(tmpDir);
      expect(result.ok).toBe(true);
      if (result.ok) {
        // Array should be treated as empty (no entries)
        expect(result.value.agents).toEqual({});
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// parseAgentMappingEnvelope — direct unit tests (one per parser arm)
// ---------------------------------------------------------------------------

/**
 * Direct tests for parseAgentMappingEnvelope().
 *
 * Plan item B6 required "one per parser arm": ok, skip, warn.
 * The function was previously covered only transitively through the
 * canonicalise-agent-keys-v1 migration harness.
 *
 * Each arm is pinned via its discriminant (`kind`) and the detail substrings
 * the migration tests already rely on.
 */
describe('parseAgentMappingEnvelope', () => {
  let dir: string;
  let filePath: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-parse-envelope-'));
    filePath = path.join(dir, 'agent-models.json');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  // --- ok arm ---

  it('ok: valid envelope with agents object returns kind=ok and rawAgents verbatim', async () => {
    // {"agents":{"x":42}} — rawAgents.x must be 42 (no coercion, no filtering)
    await fs.writeFile(filePath, '{"agents":{"x":42}}', 'utf-8');
    const result = await parseAgentMappingEnvelope(filePath);
    expect(result.kind).toBe('ok');
    if (result.kind === 'ok') {
      expect(result.rawAgents['x']).toBe(42);
    }
  });

  // --- skip arms ---

  it('skip: file absent (ENOENT) returns kind=skip', async () => {
    const missing = path.join(dir, 'nonexistent.json');
    const result = await parseAgentMappingEnvelope(missing);
    expect(result.kind).toBe('skip');
  });

  it('skip: empty file returns kind=skip', async () => {
    await fs.writeFile(filePath, '', 'utf-8');
    const result = await parseAgentMappingEnvelope(filePath);
    expect(result.kind).toBe('skip');
  });

  it('skip: BOM-only file returns kind=skip', async () => {
    // U+FEFF stripped → empty string → skip
    await fs.writeFile(filePath, '﻿', 'utf-8');
    const result = await parseAgentMappingEnvelope(filePath);
    expect(result.kind).toBe('skip');
  });

  // --- warn arms ---

  it('warn: invalid JSON — message contains "invalid JSON"', async () => {
    await fs.writeFile(filePath, 'not valid json {{{', 'utf-8');
    const result = await parseAgentMappingEnvelope(filePath);
    expect(result.kind).toBe('warn');
    if (result.kind === 'warn') {
      expect(result.message).toContain('invalid JSON');
    }
  });

  it('warn: unreadable file — message contains "cannot read"', async () => {
    await fs.writeFile(filePath, '{"agents":{}}', 'utf-8');
    await fs.chmod(filePath, 0o000);

    // Guard: running as root ignores mode bits — skip rather than assert falsely.
    let readable = true;
    try { await fs.readFile(filePath, 'utf-8'); } catch { readable = false; }
    if (readable) {
      await fs.chmod(filePath, 0o644);
      return;
    }

    try {
      const result = await parseAgentMappingEnvelope(filePath);
      expect(result.kind).toBe('warn');
      if (result.kind === 'warn') {
        expect(result.message).toContain('cannot read');
      }
    } finally {
      await fs.chmod(filePath, 0o644).catch(() => undefined);
    }
  });

  it('warn: non-object agents field — message contains "non-object agents field"', async () => {
    await fs.writeFile(filePath, '{"agents":[1,2,3]}', 'utf-8');
    const result = await parseAgentMappingEnvelope(filePath);
    expect(result.kind).toBe('warn');
    if (result.kind === 'warn') {
      expect(result.message).toContain('non-object agents field');
    }
  });

  // --- arms ~:247-249 and ~:253-255 (previously untested) ---

  it('warn: top-level JSON non-object (bare number) — message contains "not a JSON object"', async () => {
    // Arm ~:247-249: parsed is a primitive, not an object → kind=warn
    await fs.writeFile(filePath, '42', 'utf-8');
    const result = await parseAgentMappingEnvelope(filePath);
    expect(result.kind).toBe('warn');
    if (result.kind === 'warn') {
      expect(result.message).toContain('not a JSON object');
    }
  });

  // --- the cause names what a caller can retry and what it cannot ---

  it.each([
    ['invalid JSON', 'not valid json {{{', 'invalid'],
    ['a top-level value that is not an object', '42', 'invalid'],
    ['an agents field that is not an object', '{"agents":[1]}', 'invalid'],
    ['a file over the byte limit', JSON.stringify({ agents: {}, extra: 'x'.repeat(256 * 1024) }), 'too-large'],
    ['more rows than the row limit', JSON.stringify({ agents: Object.fromEntries(Array.from({ length: 1025 }, (_, i) => [`row-${i}`, {}])) }), 'too-many-rows'],
  ] as const)('warn cause: %s', async (_name, content, cause) => {
    await fs.writeFile(filePath, content, 'utf-8');
    expect(await parseAgentMappingEnvelope(filePath)).toMatchObject({ kind: 'warn', cause });
  });

  it('warn cause: a folder where the file belongs is a read error that can pass', async () => {
    await fs.mkdir(filePath);
    expect(await parseAgentMappingEnvelope(filePath)).toMatchObject({ kind: 'warn', cause: 'unreadable' });
  });

  it('skip: agents field is null — kind=skip (no agents to migrate)', async () => {
    // Arm ~:253-255: rawAgents is null → kind=skip (treated as absent, nothing to migrate)
    await fs.writeFile(filePath, '{"agents":null}', 'utf-8');
    const result = await parseAgentMappingEnvelope(filePath);
    expect(result.kind).toBe('skip');
  });
});

describe('saveAgentMappingEnvelope error kinds', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-save-envelope-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('names the row limit and leaves no file', async () => {
    const agents = Object.fromEntries(Array.from({ length: 1025 }, (_, i) => [`row-${i}`, {}]));
    expect(await saveAgentMappingEnvelope(dir, { agents })).toEqual({
      ok: false, error: { kind: 'too-many-rows', message: 'Too many agent mapping rows.' },
    });
    await expect(fs.stat(path.join(dir, 'agent-models.json'))).rejects.toThrow();
  });

  it('names the byte limit and leaves no file', async () => {
    expect(await saveAgentMappingEnvelope(dir, { agents: { git: { note: 'x'.repeat(256 * 1024) } } })).toEqual({
      ok: false, error: { kind: 'too-large', message: 'The agent mapping is too large.' },
    });
    await expect(fs.stat(path.join(dir, 'agent-models.json'))).rejects.toThrow();
  });

  it('names a failed write as one that can pass', async () => {
    await fs.mkdir(path.join(dir, 'agent-models.json'));
    expect(await saveAgentMappingEnvelope(dir, { agents: {} })).toMatchObject({
      ok: false, error: { kind: 'write-failed' },
    });
  });
});

// ---------------------------------------------------------------------------
// loadShippedAgentDefaults — compiled dir wins over source dir
// ---------------------------------------------------------------------------
//
// Shipped defaults are read live from the agent files at convergence time, so
// once an agent is generated into dist/agents/ its frontmatter must be the one
// that answers "what model did devflow ship for this agent?". The dirs are
// most-preferred first (the convention owned by agentSourceDirs()) and the
// first to supply a name wins; they are injectable so the precedence can be
// proved against a synthetic tree instead of the live build state.

/**
 * Write a minimal agent file carrying a model: key (and an effort: key when
 * `effort` is given). Shared by the describes below.
 */
async function writeAgentFile(dir: string, name: string, model: string, effort?: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const effortLine = effort === undefined ? '' : `effort: ${effort}\n`;
  await fs.writeFile(
    path.join(dir, `${name}.md`),
    `---\nname: ${name}\nmodel: ${model}\n${effortLine}---\n\nbody\n`,
    'utf-8',
  );
}

describe('loadShippedAgentDefaults — compiled over source merge', () => {
  let mergeTmp: string;

  beforeEach(async () => {
    mergeTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-shipped-defaults-'));
  });

  afterEach(async () => {
    await fs.rm(mergeTmp, { recursive: true, force: true });
  });

  it('covers every agent in the registry, not merely "some agents were scanned"', async () => {
    // `scanned > 0` would survive 15 of 16 agents silently disappearing (GAP-07).
    const defaults = await loadShippedAgentDefaults();
    expect(Object.keys(defaults)).toEqual(expect.arrayContaining([...getAllAgentNames()]));
  });

  it('reports the git agent as haiku from the live tree', async () => {
    const defaults = await loadShippedAgentDefaults();
    expect(defaults['git']?.model).toBe('haiku');
  });

  it('reads an agent that exists ONLY in the compiled dir', async () => {
    const srcDir = path.join(mergeTmp, 'src-agents');
    const distDir = path.join(mergeTmp, 'dist-agents');
    await writeAgentFile(srcDir, 'other', 'sonnet');
    await writeAgentFile(distDir, 'git', 'haiku');

    const defaults = await loadShippedAgentDefaults([distDir, srcDir]);
    expect(defaults['git']?.model).toBe('haiku');
    expect(defaults['other']?.model).toBe('sonnet');
  });

  it('known-bad probe: dropping the compiled dir loses the generated agent', async () => {
    // Non-vacuity for the test above: without the dist side, git is simply absent.
    const srcDir = path.join(mergeTmp, 'src-agents');
    const distDir = path.join(mergeTmp, 'dist-agents');
    await writeAgentFile(srcDir, 'other', 'sonnet');
    await writeAgentFile(distDir, 'git', 'haiku');

    const srcOnly = await loadShippedAgentDefaults([srcDir]);
    expect(srcOnly['git']).toBeUndefined();
    expect(srcOnly['other']?.model).toBe('sonnet');
  });

  it('lets the compiled dir win for a name present in both', async () => {
    const srcDir = path.join(mergeTmp, 'src-agents');
    const distDir = path.join(mergeTmp, 'dist-agents');
    await writeAgentFile(srcDir, 'git', 'opus');
    await writeAgentFile(distDir, 'git', 'haiku');

    expect((await loadShippedAgentDefaults([distDir, srcDir]))['git']?.model).toBe('haiku');
    // Reversing the order must change the answer, or the precedence proves nothing.
    expect((await loadShippedAgentDefaults([srcDir, distDir]))['git']?.model).toBe('opus');
  });

  it('tolerates an absent compiled dir', async () => {
    const srcDir = path.join(mergeTmp, 'src-agents');
    await writeAgentFile(srcDir, 'git', 'haiku');

    const defaults = await loadShippedAgentDefaults([path.join(mergeTmp, 'no-such-dir'), srcDir]);
    expect(defaults['git']?.model).toBe('haiku');
  });

  it('ignores non-.md entries in either dir', async () => {
    const srcDir = path.join(mergeTmp, 'src-agents');
    const distDir = path.join(mergeTmp, 'dist-agents');
    await writeAgentFile(srcDir, 'git', 'haiku');
    await fs.mkdir(distDir, { recursive: true });
    await fs.writeFile(path.join(distDir, 'git.mds'), '---\nmodel: opus\n---\n', 'utf-8');

    // The .mds source must not be mistaken for a compiled agent.
    expect((await loadShippedAgentDefaults([distDir, srcDir]))['git']?.model).toBe('haiku');
  });
});

// ---------------------------------------------------------------------------
// loadShippedAgentDefaults — shipped effort (D-SHIPPED-EFFORT)
// ---------------------------------------------------------------------------

describe('loadShippedAgentDefaults — shipped effort', () => {
  let effortTmp: string;

  beforeEach(async () => {
    effortTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-shipped-effort-'));
  });

  afterEach(async () => {
    await fs.rm(effortTmp, { recursive: true, force: true });
  });

  it('returns { model, effort } per agent, with effort undefined where none ships', async () => {
    const srcDir = path.join(effortTmp, 'src-agents');
    await writeAgentFile(srcDir, 'code', 'sonnet', 'medium');
    await writeAgentFile(srcDir, 'review', 'opus');

    const defaults = await loadShippedAgentDefaults([srcDir]);

    expect(defaults['code']).toEqual({ model: 'sonnet', effort: 'medium' });
    expect(defaults['review']?.model).toBe('opus');
    expect(defaults['review']?.effort).toBeUndefined();
  });

  it('dist-over-src precedence holds for the whole record: effort is never read from the losing file', async () => {
    const srcDir = path.join(effortTmp, 'src-agents');
    const distDir = path.join(effortTmp, 'dist-agents');
    await writeAgentFile(srcDir, 'git', 'opus', 'max');
    await writeAgentFile(distDir, 'git', 'haiku');

    const defaults = await loadShippedAgentDefaults([distDir, srcDir]);

    expect(defaults['git']?.model).toBe('haiku');
    expect(defaults['git']?.effort, 'src effort leaked into the dist record').toBeUndefined();
  });

  it('known-bad probe: reversing the order swaps the whole record, effort included', async () => {
    const srcDir = path.join(effortTmp, 'src-agents');
    const distDir = path.join(effortTmp, 'dist-agents');
    await writeAgentFile(srcDir, 'git', 'opus', 'max');
    await writeAgentFile(distDir, 'git', 'haiku', 'low');

    expect((await loadShippedAgentDefaults([distDir, srcDir]))['git']).toEqual({ model: 'haiku', effort: 'low' });
    expect((await loadShippedAgentDefaults([srcDir, distDir]))['git']).toEqual({ model: 'opus', effort: 'max' });
  });

  it('drops a shipped effort outside EFFORT_LEVELS, with one warning naming the agent', async () => {
    const srcDir = path.join(effortTmp, 'src-agents');
    await writeAgentFile(srcDir, 'code', 'sonnet', 'hgih');
    await writeAgentFile(srcDir, 'review', 'opus', 'high');
    const warnings: string[] = [];

    const defaults = await loadShippedAgentDefaults([srcDir], { onWarning: (m) => warnings.push(m) });

    expect(defaults['code']?.model, 'the model survives a bad effort').toBe('sonnet');
    expect(defaults['code']?.effort).toBeUndefined();
    expect(defaults['review']?.effort, 'a valid sibling is untouched').toBe('high');
    const naming = warnings.filter(w => w.includes('code') && w.includes('hgih'));
    expect(naming, `expected exactly one warning naming the agent:\n  ${warnings.join('\n  ')}`).toHaveLength(1);
    expect(warnings.filter(w => w.includes('review'))).toEqual([]);
  });

  it('does not warn about the effort of an agent whose losing file carries the bad value', async () => {
    const srcDir = path.join(effortTmp, 'src-agents');
    const distDir = path.join(effortTmp, 'dist-agents');
    await writeAgentFile(srcDir, 'code', 'sonnet', 'hgih');
    await writeAgentFile(distDir, 'code', 'sonnet', 'high');
    const warnings: string[] = [];

    const defaults = await loadShippedAgentDefaults([distDir, srcDir], { onWarning: (m) => warnings.push(m) });

    expect(defaults['code']?.effort).toBe('high');
    expect(warnings.filter(w => w.includes('hgih'))).toEqual([]);
  });

  it('a shipped effort of inherit is not a shipped level and is dropped', async () => {
    const srcDir = path.join(effortTmp, 'src-agents');
    await writeAgentFile(srcDir, 'code', 'sonnet', 'inherit');
    const warnings: string[] = [];

    const defaults = await loadShippedAgentDefaults([srcDir], { onWarning: (m) => warnings.push(m) });

    expect(defaults['code']?.effort).toBeUndefined();
    expect(warnings.some(w => w.includes('code'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// loadShippedAgentDefaults — registry-gap warning
// ---------------------------------------------------------------------------
//
// A registry agent whose file is in NEITHER source directory has no shipped
// default, and every downstream answer degrades quietly: resolveEffective
// returns model === undefined, reapplyAgentMapping buckets the agent
// 'unchanged', and `devflow agents --list` renders a blank default. The live
// shape that produces it is ordinary — `npm run build:cli` leaves dist/agents/
// unbuilt while the generated agent has no .md in the source tree — and its
// worst consequence is that disabling the proxy silently fails to revert a
// GPT-pinned agent (a feature is OFF when its files say so).
// The installer throws on the same invariant; a read path that must keep
// rendering warns instead.

describe('loadShippedAgentDefaults — registry-gap warning', () => {
  let gapTmp: string;
  /** Every registry agent except the one deliberately left unresolvable. */
  const MISSING = 'git';

  beforeEach(async () => {
    gapTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-shipped-gap-'));
  });

  afterEach(async () => {
    await fs.rm(gapTmp, { recursive: true, force: true });
  });

  /** A source tree holding every registry agent except MISSING (the build:cli-only shape). */
  async function srcWithoutMissing(): Promise<string> {
    const srcDir = path.join(gapTmp, 'src-agents');
    for (const name of getAllAgentNames()) {
      if (name === MISSING) continue;
      await writeAgentFile(srcDir, name, 'sonnet');
    }
    return srcDir;
  }

  it('warns once, naming the unresolved agent and the build step', async () => {
    const srcDir = await srcWithoutMissing();
    const warnings: string[] = [];

    const defaults = await loadShippedAgentDefaults(
      [path.join(gapTmp, 'no-such-dist-dir'), srcDir],
      { onWarning: (msg) => warnings.push(msg) },
    );

    expect(defaults[MISSING], 'the gap is real — the agent has no shipped default').toBeUndefined();
    expect(warnings, 'the gap must be reported as ONE aggregate warning').toHaveLength(1);
    expect(warnings[0]).toContain(MISSING);
    expect(warnings[0]).toContain('npm run build:mds');
  });

  it('non-vacuity: no warning when every registry agent resolves', async () => {
    const srcDir = await srcWithoutMissing();
    const distDir = path.join(gapTmp, 'dist-agents');
    await writeAgentFile(distDir, MISSING, 'haiku');
    const warnings: string[] = [];

    const defaults = await loadShippedAgentDefaults([distDir, srcDir], {
      onWarning: (msg) => warnings.push(msg),
    });

    expect(defaults[MISSING]?.model).toBe('haiku');
    expect(warnings, 'a complete tree must warn about nothing').toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// reapplyAgentMapping — the gap reaches the caller on the proxy-disable path
// ---------------------------------------------------------------------------

describe('reapplyAgentMapping — unresolved shipped default is reported, not silent', () => {
  let gapTmp: string;
  let installDir: string;
  let devflowDir: string;
  const MISSING = 'git';
  const EXTERNAL = 'gpt-5.6-sol';

  beforeEach(async () => {
    gapTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-reapply-gap-'));
    installDir = path.join(gapTmp, 'install');
    devflowDir = path.join(gapTmp, 'devflow');
    await fs.mkdir(installDir, { recursive: true });
    await fs.mkdir(devflowDir, { recursive: true });

    // The installed agent is pinned to an external model, as proxy --enable left it.
    await fs.writeFile(
      path.join(installDir, `${MISSING}.md`),
      `---\nname: Git\nmodel: ${EXTERNAL}\n---\n\nbody\n`,
      'utf-8',
    );
    await saveAgentMapping(devflowDir, {
      version: 1,
      agents: { [MISSING]: { model: EXTERNAL } },
    });
  });

  afterEach(async () => {
    await fs.rm(gapTmp, { recursive: true, force: true });
  });

  /** Source tree missing the generated agent; dist/agents/ absent (build:cli-only). */
  async function unbuiltDirs(): Promise<[string, string]> {
    const srcDir = path.join(gapTmp, 'src-agents');
    for (const name of getAllAgentNames()) {
      if (name === MISSING) continue;
      await writeAgentFile(srcDir, name, 'sonnet');
    }
    return [path.join(gapTmp, 'no-such-dist-dir'), srcDir];
  }

  it('revertExternalAgents reports the gap for the agent it could not revert', async () => {
    const warnings: string[] = [];
    const result = await revertExternalAgents({
      installDir,
      devflowDir,
      agentSourceDirs: await unbuiltDirs(),
      onWarning: (msg) => warnings.push(msg),
    });

    // The revert genuinely cannot happen — there is no shipped default to revert TO.
    const content = await fs.readFile(path.join(installDir, `${MISSING}.md`), 'utf-8');
    expect(content, 'without a shipped default the external model stays pinned').toContain(EXTERNAL);
    expect(result.unchanged, 'the agent is bucketed unchanged — that is the silent no-op').toContain(MISSING);

    // ...and that no-op must be visible to the caller rather than inferred.
    expect(
      result.warnings.some(w => w.includes(MISSING) && w.includes('npm run build:mds')),
      `no warning named the unrevertable agent:\n  ${result.warnings.join('\n  ')}`,
    ).toBe(true);
    expect(warnings, 'the live onWarning channel must see it too').toEqual(result.warnings);
  });

  it('non-vacuity: a resolvable shipped default reverts and warns about nothing', async () => {
    const [, srcDir] = await unbuiltDirs();
    const distDir = path.join(gapTmp, 'dist-agents');
    await writeAgentFile(distDir, MISSING, 'haiku');

    const result = await revertExternalAgents({
      installDir,
      devflowDir,
      agentSourceDirs: [distDir, srcDir],
    });

    const content = await fs.readFile(path.join(installDir, `${MISSING}.md`), 'utf-8');
    expect(content).toContain('model: haiku');
    expect(result.updated).toContain(MISSING);
    expect(result.warnings).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// reapplyAgentMapping — a shipped effort survives a reapply (D-SHIPPED-EFFORT)
// ---------------------------------------------------------------------------
//
// Reapply used to write `effort: effective.effort ?? null`, which removes the
// effort line from every installed agent that the mapping has no effort for —
// including one that SHIPS an effort. These tests inject a source tree of their
// own, so they hold whatever the shipped table says; the real shipped tree goes
// through a reapply in tests/agent-models-worker.test.ts.

describe('reapplyAgentMapping — shipped effort survives', () => {
  let tmp: string;
  let installDir: string;
  let devflowDir: string;
  let srcDir: string;

  /** The installed bytes `devflow init` would write for an agent shipping effort: medium. */
  const SHIPPED_CODE = '---\nname: Code\nmodel: sonnet\neffort: medium\n---\n\nbody\n';

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-reapply-effort-'));
    installDir = path.join(tmp, 'install');
    devflowDir = path.join(tmp, 'devflow');
    srcDir = path.join(tmp, 'src-agents');
    await fs.mkdir(installDir, { recursive: true });
    await fs.mkdir(devflowDir, { recursive: true });
    await writeAgentFile(srcDir, 'code', 'sonnet', 'medium');
    await writeAgentFile(srcDir, 'validate', 'haiku');
    await fs.writeFile(path.join(installDir, 'code.md'), SHIPPED_CODE, 'utf-8');
    await fs.writeFile(path.join(installDir, 'validate.md'), '---\nname: Validate\nmodel: haiku\n---\n\nbody\n', 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  const reapply = () => reapplyAgentMapping({
    installDir,
    devflowDir,
    proxyEnabled: false,
    agentSourceDirs: [path.join(tmp, 'no-such-dist'), srcDir],
  });

  const installedCode = () => fs.readFile(path.join(installDir, 'code.md'), 'utf-8');

  it('strip regression: an unrelated entry leaves the shipped effort and reports the agent unchanged', async () => {
    await saveAgentMapping(devflowDir, { version: 1, agents: { validate: { model: 'haiku' } } });

    const result = await reapply();

    expect(await installedCode()).toBe(SHIPPED_CODE);
    expect(result.unchanged).toContain('code');
    expect(result.updated).not.toContain('code');
  });

  it('an empty mapping keeps the shipped effort', async () => {
    const result = await reapply();

    expect(await installedCode()).toBe(SHIPPED_CODE);
    expect(result.unchanged).toContain('code');
  });

  it('a mapping effort level replaces the shipped effort', async () => {
    await saveAgentMapping(devflowDir, { version: 1, agents: { code: { effort: 'max' } } });

    const result = await reapply();

    expect(await installedCode()).toContain('effort: max');
    expect(await installedCode()).not.toContain('effort: medium');
    expect(result.updated).toContain('code');
  });

  it('a mapping inherit removes the effort line', async () => {
    await saveAgentMapping(devflowDir, { version: 1, agents: { code: { effort: 'inherit' } } });

    const result = await reapply();

    expect(await installedCode()).toBe('---\nname: Code\nmodel: sonnet\n---\n\nbody\n');
    expect(result.updated).toContain('code');
  });

  it('dropping the mapping effort ("--effort default") restores the shipped effort on the next reapply', async () => {
    await saveAgentMapping(devflowDir, { version: 1, agents: { code: { effort: 'inherit' } } });
    await reapply();
    expect(await installedCode()).not.toContain('effort:');

    await saveAgentMapping(devflowDir, { version: 1, agents: {} });
    const result = await reapply();

    expect(await installedCode()).toBe(SHIPPED_CODE);
    expect(result.updated).toContain('code');
  });

  it('a dormant external model keeps the shipped model and still applies the shipped effort', async () => {
    await saveAgentMapping(devflowDir, { version: 1, agents: { code: { model: 'gpt-5.6-sol' } } });

    const result = await reapply();

    expect(await installedCode()).toBe(SHIPPED_CODE);
    expect(result.unchanged).toContain('code');
  });
});

// ---------------------------------------------------------------------------
// carryAgentOverrides — the converge's frontmatter carry
// ---------------------------------------------------------------------------

it.each([['grok', undefined], ['cursor:grok-4.5', undefined], ['opus', 'cursor']])(
  'says that the route of a carried line with model %s and provider %s is removed', (model, provider) => {
    const source = '---\nname: Code\nmodel: sonnet\n---\n';
    const line = provider === undefined ? '' : `provider: ${provider}\n`;
    const warnings: string[] = [];
    expect(carryAgentOverrides(source, `---\nname: Code\nmodel: ${model}\n${line}---\n`,
      { agent: 'code', onWarning: message => warnings.push(message) })).toBe(source);
    expect(warnings).toEqual([expect.stringContaining(`"code" has a model of the removed Cursor route: model "${model}"`)]);
  });

describe('carryAgentOverrides', () => {
  const shipped = '---\nname: Code\nmodel: sonnet\neffort: high\n---\n\nbody ON\n';
  const variant = '---\nname: Code\nmodel: sonnet\neffort: high\n---\n\nbody OFF\n';

  it('carries the installed model and effort into the source text and leaves the body alone', () => {
    const installed = '---\nname: Code\nmodel: opus\neffort: low\n---\n\nbody ON\n';

    expect(carryAgentOverrides(variant, installed)).toBe('---\nname: Code\nmodel: opus\neffort: low\n---\n\nbody OFF\n');
  });

  it('carries a bare pair unless the running catalog proves a mismatch', () => {
    const source = '---\nmodel: sonnet\n---\nSource.\n';
    const installed = '---\nmodel: neon\nprovider: kimi\neffort: low\n---\nInstalled.\n';
    const carried = installed.replace('Installed.', 'Source.');
    const warnings: string[] = [];
    const catalog = modelCatalog([modelRow('kimi', 'neon')]);
    const options = { catalog, agent: 'code', onWarning: (message: string) => warnings.push(message) };
    expect(carryAgentOverrides(source, installed, { ...options, relayVersion: PINNED_RELAY_VERSION })).toBe(carried);
    expect(carryAgentOverrides(source, installed.replace('provider: kimi', 'provider: codex'), { ...options, relayVersion: PINNED_RELAY_VERSION })).toBe(source);
    expect(carryAgentOverrides(source, installed, { ...options, relayVersion: '0.20.0' })).toBe(carried);
    expect(warnings).toEqual([expect.stringContaining('mismatch for "code"')]);
  });

  it.each([
    'model: grok\nprovider: cursor', 'model: composer\nprovider: cursor', 'model: cursor:grok-4.7-high\nprovider: cursor',
    'model: cursor:grok-4.7-high', 'model: grok',
  ])('does not carry the old Cursor lines %j into a new agent file', lines => {
    const source = '---\nmodel: sonnet\n---\nSource.\n';
    const installed = `---\n${lines}\n---\nInstalled.\n`;
    const catalog = modelCatalog([modelRow('grok', 'grok')]);
    expect(carryAgentOverrides(source, installed, { catalog, agent: 'code', relayVersion: PINNED_RELAY_VERSION })).toBe(source);
  });

  it('returns the source unchanged when the installed copy already holds the shipped values', () => {
    expect(carryAgentOverrides(variant, shipped)).toBe(variant);
  });

  it('an installed copy with no effort line (mapping "inherit") drops the shipped effort, as the reapply does', () => {
    const installed = '---\nname: Code\nmodel: sonnet\n---\n\nbody ON\n';

    expect(carryAgentOverrides(variant, installed)).toBe('---\nname: Code\nmodel: sonnet\n---\n\nbody OFF\n');
  });

  it('agrees with reapplyAgentMapping: carrying an installed copy that was reapplied yields what the reapply would write', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-carry-'));
    try {
      const installDir = path.join(dir, 'installed');
      const sourceDir = path.join(dir, 'source');
      const devflowDir = path.join(dir, 'devflow');
      await fs.mkdir(installDir, { recursive: true });
      await fs.mkdir(sourceDir, { recursive: true });
      await fs.mkdir(devflowDir, { recursive: true });
      await fs.writeFile(path.join(sourceDir, 'code.md'), variant, 'utf-8');
      await fs.writeFile(path.join(installDir, 'code.md'), shipped, 'utf-8');
      await saveAgentMapping(devflowDir, { version: 1, agents: { code: { model: 'opus', effort: 'low' } } });

      await reapplyAgentMapping({ installDir, devflowDir, proxyEnabled: false, agentSourceDirs: [sourceDir] });
      const reapplied = await fs.readFile(path.join(installDir, 'code.md'), 'utf-8');

      expect(carryAgentOverrides(variant, reapplied)).toBe(
        '---\nname: Code\nmodel: opus\neffort: low\n---\n\nbody OFF\n',
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('known-bad probe: an installed model that fails the model-name charset is never copied into the source', () => {
    const installed = '---\nname: Code\nmodel: "opus\\ntools: bash"\neffort: high\n---\n';

    expect(carryAgentOverrides(variant, installed)).toBe(variant);
  });

  it('an installed effort that is not an effort level is never copied into the source', () => {
    const installed = '---\nname: Code\nmodel: opus\neffort: turbo\n---\n';

    expect(carryAgentOverrides(variant, installed)).toBe(variant);
  });

  it('returns the source unchanged when either side has no frontmatter, or the installed copy has no model', () => {
    expect(carryAgentOverrides(variant, 'code ON\n')).toBe(variant);
    expect(carryAgentOverrides('code OFF\n', shipped)).toBe('code OFF\n');
    expect(carryAgentOverrides(variant, '---\nname: Code\n---\n\nbody\n')).toBe(variant);
  });

  it('reads only the leading frontmatter block of the installed copy', () => {
    const installed = '---\nname: Code\nmodel: sonnet\neffort: high\n---\n\nmodel: opus\neffort: low\n';

    expect(carryAgentOverrides(variant, installed)).toBe(variant);
  });

  it('keeps the file\'s CRLF line endings', () => {
    const crlfVariant = variant.replace(/\n/g, '\r\n');
    const installed = '---\r\nname: Code\r\nmodel: opus\r\neffort: low\r\n---\r\n\r\nbody ON\r\n';

    expect(carryAgentOverrides(crlfVariant, installed)).toBe(
      '---\r\nname: Code\r\nmodel: opus\r\neffort: low\r\n---\r\n\r\nbody OFF\r\n',
    );
  });
});

// ---------------------------------------------------------------------------
// AC-301: a saved `devflow agents` override still wins over a shipped sonnet tier
// ---------------------------------------------------------------------------

describe('a saved override wins over the shipped sonnet tiers of Evaluate and Explore (AC-301)', () => {
  let installDir: string;
  let devflowDir: string;

  beforeEach(async () => {
    installDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-ac301-install-'));
    devflowDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-ac301-state-'));
  });

  afterEach(async () => {
    await fs.rm(installDir, { recursive: true, force: true });
    await fs.rm(devflowDir, { recursive: true, force: true });
  });

  it('reads sonnet from the shipped files: Evaluate at medium effort, Explore at high', async () => {
    const defaults = await loadShippedAgentDefaults();
    expect(defaults['evaluate']).toMatchObject({ model: 'sonnet', effort: 'medium' });
    expect(defaults['explore']).toMatchObject({ model: 'sonnet', effort: 'high' });
  });

  it.each(['evaluate', 'explore'])('%s: the override survives a re-init that copies the shipped file again', async (name) => {
    await saveAgentMapping(devflowDir, { version: 1, agents: { [name]: { model: 'opus', effort: 'low' } } });
    const target = path.join(installDir, `${name}.md`);

    // Two inits in a row: each copies the shipped file (sonnet), then the mapping is re-applied.
    for (let init = 0; init < 2; init++) {
      await fs.writeFile(target, resolveAgentSource(name).content, 'utf-8');
      await reapplyAgentMapping({ installDir, devflowDir, proxyEnabled: false });

      const after = await fs.readFile(target, 'utf-8');
      expect(after, `${name} init ${init + 1}`).toMatch(/^model: opus$/m);
      expect(after, `${name} init ${init + 1}`).toMatch(/^effort: low$/m);
    }
  });

  it('applying an Explore override touches only model and effort: the read-only frontmatter stays', async () => {
    const shipped = resolveAgentSource('explore').content;
    const target = path.join(installDir, 'explore.md');
    await fs.writeFile(target, shipped, 'utf-8');
    await saveAgentMapping(devflowDir, { version: 1, agents: { explore: { model: 'haiku' } } });

    await reapplyAgentMapping({ installDir, devflowDir, proxyEnabled: false });

    const after = await fs.readFile(target, 'utf-8');
    expect(after).toMatch(/^model: haiku$/m);
    expect(after).toMatch(/^omitClaudeMd: true$/m);
    expect(after).toMatch(/^tools:\n {2}- Read\n {2}- Bash$/m);
    expect(after.replace(/^model: haiku$/m, 'model: sonnet')).toBe(shipped);
  });

  it('with no override the shipped sonnet stays', async () => {
    for (const name of ['evaluate', 'explore']) {
      const target = path.join(installDir, `${name}.md`);
      await fs.writeFile(target, resolveAgentSource(name).content, 'utf-8');
    }
    await reapplyAgentMapping({ installDir, devflowDir, proxyEnabled: false });
    for (const name of ['evaluate', 'explore']) {
      expect(await fs.readFile(path.join(installDir, `${name}.md`), 'utf-8')).toMatch(/^model: sonnet$/m);
    }
  });
});

// ---------------------------------------------------------------------------
// #756: a saved `devflow agents` override still wins over Plan's shipped Opus tier
// ---------------------------------------------------------------------------

describe('a saved override wins over the shipped opus tier of Plan (#756)', () => {
  let installDir: string;
  let devflowDir: string;

  beforeEach(async () => {
    installDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-plan-install-'));
    devflowDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-plan-state-'));
  });

  afterEach(async () => {
    await fs.rm(installDir, { recursive: true, force: true });
    await fs.rm(devflowDir, { recursive: true, force: true });
  });

  it('reads opus at high effort from the shipped file', async () => {
    const defaults = await loadShippedAgentDefaults();
    expect(defaults['plan']).toMatchObject({ model: 'opus', effort: 'high' });
  });

  it('the override survives a re-init that copies the shipped file again', async () => {
    await saveAgentMapping(devflowDir, { version: 1, agents: { plan: { model: 'sonnet', effort: 'medium' } } });
    const target = path.join(installDir, 'plan.md');

    // Two inits in a row: each copies the shipped file (opus), then the mapping is re-applied.
    for (let init = 0; init < 2; init++) {
      await fs.writeFile(target, resolveAgentSource('plan').content, 'utf-8');
      await reapplyAgentMapping({ installDir, devflowDir, proxyEnabled: false });

      const after = await fs.readFile(target, 'utf-8');
      expect(after, `init ${init + 1}`).toMatch(/^model: sonnet$/m);
      expect(after, `init ${init + 1}`).toMatch(/^effort: medium$/m);
    }
  });

  it('applying an override touches only model and effort: the read-only frontmatter stays', async () => {
    const shipped = resolveAgentSource('plan').content;
    const target = path.join(installDir, 'plan.md');
    await fs.writeFile(target, shipped, 'utf-8');
    await saveAgentMapping(devflowDir, { version: 1, agents: { plan: { model: 'sonnet' } } });

    await reapplyAgentMapping({ installDir, devflowDir, proxyEnabled: false });

    const after = await fs.readFile(target, 'utf-8');
    expect(after).toMatch(/^model: sonnet$/m);
    expect(after).toMatch(/^name: Plan$/m);
    expect(after).toMatch(/^omitClaudeMd: true$/m);
    expect(after).toMatch(/^tools:\n {2}- Read\n {2}- Bash$/m);
    expect(after.replace(/^model: sonnet$/m, 'model: opus')).toBe(shipped);
  });

  it('with no override the shipped opus stays', async () => {
    const target = path.join(installDir, 'plan.md');
    await fs.writeFile(target, resolveAgentSource('plan').content, 'utf-8');
    await reapplyAgentMapping({ installDir, devflowDir, proxyEnabled: false });
    expect(await fs.readFile(target, 'utf-8')).toMatch(/^model: opus$/m);
  });
});
