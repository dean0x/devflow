/** Stored effort, retired mapping rows and reapply behavior. */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  agentOnlyMapping,
  hasAgentMappingEntries,
  countExternalMappedAgents,
  readAgentMapping,
  reapplyAgentMapping,
  saveAgentMapping,
  type AgentMappingFile,
} from '../src/core/agent-models.js';
import { readFrontmatterEffort } from '../src/core/agent-frontmatter.js';
import { getAllAgentNames } from '../src/core/plugins.js';
import { loadFile, resolveAgentSource } from './helpers.js';
import { AGENT_CONFIG } from './fixtures/agent-config.js';

const file = (agents: AgentMappingFile['agents']): AgentMappingFile => ({ version: 1, agents });

async function seedMapping(dir: string, agents: AgentMappingFile['agents']): Promise<void> {
  await fs.writeFile(path.join(dir, 'agent-models.json'), JSON.stringify(file(agents)));
}

describe('readAgentMapping — stored effort', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-agent-worker-read-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const writeRaw = (agents: unknown) =>
    fs.writeFile(path.join(dir, 'agent-models.json'), JSON.stringify({ version: 1, agents }), 'utf-8');

  it('reads effort inherit on an agent with no warning', async () => {
    await writeRaw({ code: { effort: 'inherit' } });
    const warnings: string[] = [];

    const result = await readAgentMapping(dir, { onWarning: (m) => warnings.push(m) });

    expect(result.ok && result.value.agents['code']?.effort).toBe('inherit');
    expect(warnings).toEqual([]);
  });

  it('still drops the literal "default" effort, which is a CLI word and never stored', async () => {
    await writeRaw({ code: { effort: 'default' } });
    const warnings: string[] = [];

    const result = await readAgentMapping(dir, { onWarning: (m) => warnings.push(m) });

    expect(result.ok && result.value.agents['code']?.effort).toBeUndefined();
    expect(warnings.some(w => w.includes('default'))).toBe(true);
  });

  it.each([
    { model: 'sonnet', provider: 'cursor' }, { model: 'cursor:opus' }, { model: 'codex:sol' },
    { model: 'kimi:' }, { model: 'other:opus' },
  ])('reads retired row %j without a warning and keeps it on save', async pair => {
    const memory = { ...pair, effort: 'low', fallback: ['sol'] };
    await writeRaw({ memory });
    const warnings: string[] = [];
    const result = await readAgentMapping(dir, { onWarning: message => warnings.push(message) });
    expect(result.ok && result.value.agents.memory).toEqual({});
    expect(warnings).toEqual([]);
    if (!result.ok) return;
    await saveAgentMapping(dir, file({ ...result.value.agents, code: { model: 'opus' } }));
    expect(JSON.parse(await fs.readFile(path.join(dir, 'agent-models.json'), 'utf8')).agents.memory).toEqual(memory);
  });

  it('an external model is still valid for an ordinary agent', async () => {
    await writeRaw({ code: { model: 'gpt-5.6-sol' } });

    const result = await readAgentMapping(dir);

    expect(result.ok && result.value.agents['code']?.model).toBe('gpt-5.6-sol');
  });
});

// ---------------------------------------------------------------------------
// agentOnlyMapping / hasAgentMappingEntries / countExternalMappedAgents
// ---------------------------------------------------------------------------

describe('agentOnlyMapping', () => {
  it('drops retired rows and keeps every other key, unknown names included', () => {
    const mapping = file({
      code: { model: 'opus' },
      memory: { model: 'sonnet' },
      'third-party-agent': { effort: 'low' },
    });

    expect(Object.keys(agentOnlyMapping(mapping)).sort()).toEqual(['code', 'third-party-agent']);
  });

  it('does not mutate the mapping', () => {
    const mapping = file({ code: { model: 'opus' }, memory: { model: 'sonnet' } });

    agentOnlyMapping(mapping);

    expect(Object.keys(mapping.agents).sort()).toEqual(['code', 'memory']);
  });

  it('returns no entries for a memory-only mapping', () => {
    expect(Object.keys(agentOnlyMapping(file({ memory: { effort: 'low' } })))).toEqual([]);
  });
});

describe('hasAgentMappingEntries — the init reapply gate', () => {
  it('is closed for an empty mapping', () => {
    expect(hasAgentMappingEntries(file({}))).toBe(false);
  });

  it('stays closed for an agents.memory-only mapping', () => {
    expect(hasAgentMappingEntries(file({ memory: { model: 'sonnet', effort: 'medium' } }))).toBe(false);
  });

  it('opens for one agent entry', () => {
    expect(hasAgentMappingEntries(file({ validate: { model: 'haiku' } }))).toBe(true);
  });

  it('opens for an agent entry beside a memory entry', () => {
    expect(hasAgentMappingEntries(file({ memory: { effort: 'low' }, code: { effort: 'max' } }))).toBe(true);
  });
});

describe('countExternalMappedAgents — retired rows', () => {
  it('does not count a retired entry', () => {
    // A hand-edited external model on a worker is dropped on read, but the
    // count must hold on its own: the proxy status line counts AGENTS.
    const mapping = file({
      memory: { model: 'gpt-5' }, refactor: { model: 'gpt-5' },
      'code-edit': { model: 'gpt-5' }, code: { model: 'gpt-5.6-sol' },
    });

    expect(countExternalMappedAgents(mapping)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Shipped defaults stay put: the real tree through a reapply
// ---------------------------------------------------------------------------
//
// An install at shipped defaults carries the shipped `model:` and `effort:` lines
// of every agent (the rows of tests/fixtures/agent-config.ts), and neither a
// Validate entry that restates the shipped model nor an agents.memory entry
// changes a byte of any installed agent: a shipped effort survives a reapply.

describe('reapplyAgentMapping — the real shipped tree at shipped defaults', () => {
  let tmp: string;
  let installDir: string;
  let devflowDir: string;
  const names = getAllAgentNames();

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-reapply-real-'));
    installDir = path.join(tmp, 'install');
    devflowDir = path.join(tmp, 'devflow');
    await fs.mkdir(installDir, { recursive: true });
    await fs.mkdir(devflowDir, { recursive: true });
    for (const name of names) {
      await fs.writeFile(path.join(installDir, `${name}.md`), resolveAgentSource(name).content, 'utf-8');
    }
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  const installedBytes = async (): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    for (const name of names) out.set(name, await fs.readFile(path.join(installDir, `${name}.md`), 'utf-8'));
    return out;
  };

  it('every shipped agent carries the effort of its table row, and an exempt agent carries none', async () => {
    for (const [name, content] of await installedBytes()) {
      const effort = readFrontmatterEffort(content);
      expect(effort.ok && effort.value, `${name} ships the wrong effort`).toBe(AGENT_CONFIG[name]?.effort ?? '');
    }
  });

  it('an empty mapping rewrites nothing', async () => {
    const before = await installedBytes();

    const result = await reapplyAgentMapping({ installDir, devflowDir, proxyEnabled: false });

    expect(result.updated).toEqual([]);
    expect(await installedBytes()).toEqual(before);
  });

  it('a validate entry beside an agents.memory entry leaves every installed agent byte-identical', async () => {
    const before = await installedBytes();
    await seedMapping(devflowDir, {
      validate: { model: 'haiku' },
      memory: { model: 'sonnet', effort: 'medium' },
    });

    const result = await reapplyAgentMapping({ installDir, devflowDir, proxyEnabled: false });

    expect(result.updated).toEqual([]);
    expect(await installedBytes()).toEqual(before);
  });

  it('a real override still lands, and only on its own agent', async () => {
    const before = await installedBytes();
    await seedMapping(devflowDir, { validate: { model: 'opus' }, memory: { model: 'sonnet' } });

    const result = await reapplyAgentMapping({ installDir, devflowDir, proxyEnabled: false });

    expect(result.updated).toEqual(['validate']);
    const after = await installedBytes();
    for (const name of names) {
      if (name === 'validate') expect(after.get(name)).toContain('model: opus');
      else expect(after.get(name), name).toBe(before.get(name));
    }
  });
});

// ---------------------------------------------------------------------------
// reapplyAgentMapping — the walk skips workers
// ---------------------------------------------------------------------------

describe('reapplyAgentMapping — retired rows', () => {
  let tmp: string;
  let installDir: string;
  let devflowDir: string;
  let srcDir: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-reapply-worker-'));
    installDir = path.join(tmp, 'install');
    devflowDir = path.join(tmp, 'devflow');
    srcDir = path.join(tmp, 'src-agents');
    await fs.mkdir(installDir, { recursive: true });
    await fs.mkdir(devflowDir, { recursive: true });
    await fs.mkdir(srcDir, { recursive: true });
    await fs.writeFile(path.join(srcDir, 'code.md'), '---\nname: Code\nmodel: sonnet\n---\n\nbody\n', 'utf-8');
    await fs.writeFile(path.join(installDir, 'code.md'), '---\nname: Code\nmodel: sonnet\n---\n\nbody\n', 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('creates or rewrites no memory.md and files memory in no result bucket', async () => {
    await seedMapping(devflowDir, { memory: { model: 'sonnet', effort: 'medium' }, code: { model: 'opus' } });

    const result = await reapplyAgentMapping({
      installDir,
      devflowDir,
      proxyEnabled: false,
      agentSourceDirs: [path.join(tmp, 'no-such-dist'), srcDir],
    });

    expect((await fs.readdir(installDir)).sort()).toEqual(['code.md']);
    for (const bucket of [result.updated, result.unchanged, result.skippedMissing, result.invalidMapping]) {
      expect(bucket).not.toContain('memory');
    }
    expect(result.updated).toContain('code');
  });

  it('does not touch an installed file that happens to be named memory.md', async () => {
    const stray = '---\nname: Memory\nmodel: opus\n---\n\nbody\n';
    await fs.writeFile(path.join(installDir, 'memory.md'), stray, 'utf-8');
    await seedMapping(devflowDir, { memory: { model: 'sonnet' } });

    await reapplyAgentMapping({
      installDir,
      devflowDir,
      proxyEnabled: true,
      agentSourceDirs: [path.join(tmp, 'no-such-dist'), srcDir],
    });

    expect(await fs.readFile(path.join(installDir, 'memory.md'), 'utf-8')).toBe(stray);
  });
});
