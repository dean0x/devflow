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

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readAgentMapping } from '../src/core/agent-models.js';
import { MAX_TTL_MS, modelCacheDir } from '../src/core/cache.js';
import { stripAnsi } from '../src/hud/colors.js';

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

  describe('--set external models', () => {
    const savedMapping = '{"version":1,"agents":{"code":{"model":"sonnet"}}}\n';
    const routingFile = (): string => path.join(devflowDir, 'proxy-routing.json');

    async function seedCatalog(): Promise<void> {
      const cacheDir = modelCacheDir(devflowDir);
      await fs.mkdir(cacheDir, { recursive: true });
      const data = JSON.stringify({
        schemaVersion: 1,
        kind: 'models',
        models: [
          { id: 'gpt-test', provider: 'codex', routable: true, retired: false },
          { id: 'kimi-test', provider: 'kimi', aliases: [{ name: 'k-test' }], routable: true, retired: false },
          { id: 'gemini-test', provider: 'gemini', routable: true, retired: false },
        ],
        cursor: { qualifier: 'cursor:', basePool: ['free-test'] },
      });
      await fs.writeFile(path.join(cacheDir, 'external-models-v1-test.json'), JSON.stringify({
        data, timestamp: Date.now(), ttl: MAX_TTL_MS,
      }));
    }

    it('explains the per-call paid option without naming the runtime', async () => {
      const { agentsCommand } = await import('../src/cli/commands/agents.js');
      const help = agentsCommand.helpInformation();
      expect(help).toContain('--allow-paid');
      expect(help).toContain('Cursor');
      expect(help).not.toMatch(/subswitch/i);
    });

    it.each(['cold', 'warm'])('requires --allow-paid with a %s cache even if the config permits paid models', async (cache) => {
      if (cache === 'warm') await seedCatalog();
      const routing = '{"providers":{"cursor":{"allowPaidModels":true}}}\n';
      await fs.writeFile(routingFile(), routing);
      await fs.writeFile(mappingFile, savedMapping);

      const result = await run('--set', 'code', '--model', 'cursor:paid-test');

      expect(result.exitCode).toBe(1);
      expect(result.out).toContain('--allow-paid');
      expect(result.out).not.toMatch(/subswitch/i);
      expect(await fs.readFile(mappingFile, 'utf-8')).toBe(savedMapping);
      expect(await fs.readFile(routingFile(), 'utf-8')).toBe(routing);
    });

    it('saves a paid name with per-call consent and keeps it dormant while the proxy is off', async () => {
      const agentPath = path.join(installDir, 'code.md');
      const agent = '---\nname: Code\nmodel: sonnet\n---\n';
      await fs.writeFile(agentPath, agent);

      await expect(run('--set', 'code', '--model', 'cursor:paid-test', '--allow-paid')).resolves.toMatchObject({
        exitCode: undefined,
        out: expect.stringContaining('Cursor is not turned on'),
      });

      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model: 'cursor:paid-test' } } });
      expect(await fs.readFile(agentPath, 'utf-8')).toMatch(/^model: sonnet$/m);
      await expect(fs.access(routingFile())).rejects.toMatchObject({ code: 'ENOENT' });
      const next = await run('--set', 'code', '--model', 'cursor:other-test');
      expect(next.exitCode).toBe(1);
      expect(next.out).toContain('--allow-paid');
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model: 'cursor:paid-test' } } });
    });

    it.each([
      [undefined, false],
      [{}, false],
      [{ allowPaidModels: false }, true],
    ] as const)('warns about disabled paid access only if Cursor sets it to false (%j)', async (cursor, warns) => {
      await seedCatalog();
      const routing = JSON.stringify({ providers: { cursor } });
      await fs.writeFile(routingFile(), routing);

      const result = await run('--set', 'code', '--model', 'cursor:paid-test', '--allow-paid');

      expect(result.exitCode).toBeUndefined();
      expect(result.out.includes('providers.cursor.allowPaidModels')).toBe(warns);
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
      expect(result.out).toContain('Cursor sign-in is required');
      expect(result.out).not.toContain('Cursor is not turned on');
      expect(result.out).not.toContain('allowPaidModels');
      expect(open.mock.calls.filter(([filePath]) => filePath === routingFile())).toHaveLength(1);
      expect(await fs.readFile(routingFile(), 'utf-8')).toBe(routing);
    });

    it.each([
      ['k-test', 'Kimi', 'kimi'],
      ['gemini-test', 'Gemini', 'gemini'],
      ['cursor:free-test', 'Cursor', 'cursor'],
    ])('saves %s before provider setup and prints the setup steps', async (model, label, provider) => {
      await seedCatalog();

      const result = await run('--set', 'code', '--model', model);

      expect(result.exitCode).toBeUndefined();
      expect(result.out).toContain(`${label} is not turned on`);
      expect(result.out).toContain(`providers.${provider}`);
      expect(result.out).toContain('Run devflow proxy --disable, then devflow proxy --enable.');
      expect(result.out).toContain(`${label} sign-in is required`);
      expect(result.out.indexOf(`${label} sign-in is required`)).toBeLessThan(result.out.indexOf(`${label} is not turned on`));
      expect(result.out).not.toMatch(/subswitch/i);
      expect(await readMapping()).toEqual({ version: 1, agents: { code: { model } } });
    });

    it.each([
      ['codex:gpt-test', 'Use the bare model id "gpt-test"'],
      ['kimi:kimi-test', 'Use the bare model id "kimi-test"'],
      ['gemini:gemini-test', 'Use the bare model id "gemini-test"'],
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
      expect(lines[memoryAt]).toMatch(/^memory\s+claude-sonnet-5-5\s+default\s+default \(high\)\s+worker$/);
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

      expect(line).toMatch(/^memory\s+claude-sonnet-5-5\s+sonnet\s+medium\s+worker$/);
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
      expect(line).toMatch(/^memory\s+claude-sonnet-5-5\s+default\s/);
    });

    it('an unknown agent name is still rejected', async () => {
      const result = await run('--set', 'no-such-agent', '--model', 'sonnet');

      expect(result.exitCode).toBe(1);
      expect(result.out).toContain('memory');
    });
  });
});
