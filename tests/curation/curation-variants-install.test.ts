/**
 * The curation-variant converge (D-LEARNING-VARIANT-INSTALL), against temp trees.
 *
 * Covers convergeVariantAxes (with compliance on, so only the curation switch moves), applyVariantToggle
 * and the install-side source order and skill condition in isolation: what the converge reads, what it writes,
 * what it refuses to touch and how it fails. tests/curation/
 * curation-variants-install-e2e.test.ts drives the same behaviour through the real
 * CLI under a temp HOME.
 *
 * Every converge here runs against a temp CLAUDE dir and a temp package root, and
 * the skill steps read the temp root's own src/assets/skills/apply-decisions
 * through the installer's own resolver, so the shadow rule is the production one
 * and an injected root governs the skill source as it governs the variants.
 * Nothing touches the real HOME.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import { refreshRetainedCommandsAndAgents } from '../../src/cli/commands/uninstall.js';
import { installViaFileCopy, type Spinner } from '../../src/targets/claude-code/installer.js';
import {
  applyVariantToggle,
  convergePromptVariants,
  convergeVariantAxes,
  describeVariantConverge,
  variantToggleSkew,
  MAX_CURATION_ROSTER,
  readRunningVersion,
  type ConvergeCurationVariantsResult,
} from '../../src/targets/claude-code/curation-install.js';
import { reapplyAgentMapping, saveAgentMapping } from '../../src/core/agent-models.js';
import { modelCacheDir, writeCache } from '../../src/core/cache.js';
import * as relayIdentity from '../../src/core/relay-identity.js';
import type { RoutingProviderId } from '../../src/core/routing-providers.js';
import { PINNED_RELAY_VERSION } from '../../src/core/doctor-json.js';
import { modelPayload, modelRow } from '../fixtures/model-catalog.js';
import {
  agentSourceDirs,
  commandSourceDirs,
  skillsDir,
  variantOffDir,
} from '../../src/core/assets.js';
import { ALL_SWITCHES_ON, VARIANT_AXES, type VariantSwitches } from '../../src/core/curation-variants.js';
import {
  AXIS_GATED_SKILLS,
  DEVFLOW_PLUGINS,
  buildAssetMaps,
  buildScopedSkillsMap,
  TDD_GATED_SKILLS,
  omitGatedSkills,
  skillsOf,
  type PluginDefinition,
} from '../../src/core/plugins.js';
import { assertTempHome } from '../setup/home-isolation.js';
import { testBackups } from '../helpers.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SKILL = 'test-driven-development';
const SKILL_DIR = 'devflow:test-driven-development';
/** The temp package's own skill text: not the real skill's, so a read of the wrong root shows. */
const PKG_SKILL = 'test-driven-development of the injected package root\n';

let tmp: string;
let claudeDir: string;
let devflowDir: string;
let pkg: string;
let warnings: string[];

const warn = (msg: string): void => { warnings.push(msg); };

/** Every plugin: the selection a default full install carries, test-driven-development included. */
const FULL_SELECTION: readonly PluginDefinition[] = DEVFLOW_PLUGINS;
/** A real plugin whose closure does not hold the skill (a language plugin). */
const WITHOUT_SKILL: PluginDefinition = (() => {
  const found = DEVFLOW_PLUGINS.find(plugin => !skillsOf([plugin]).has(SKILL));
  if (found === undefined) throw new Error('the registry has no plugin without test-driven-development');
  return found;
})();

async function write(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, 'utf-8');
}

async function read(file: string): Promise<string> {
  return fs.readFile(file, 'utf-8');
}

async function exists(file: string): Promise<boolean> {
  try { await fs.access(file); return true; } catch { return false; }
}

const installedCommand = (name: string): string => path.join(claudeDir, 'commands', 'devflow', `${name}.md`);
const installedAgent = (name: string): string => path.join(claudeDir, 'agents', 'devflow', `${name}.md`);
const installedSkill = (): string => path.join(claudeDir, 'skills', SKILL_DIR);

/**
 * A package root with two hosts that have an arm (one command, one agent) and one
 * command with no arm, so the "no variant, no touch" rule has a subject.
 * Tdd-on text is the normal path, tdd-off text the dist/tdd-off path.
 */
async function seedPackage(): Promise<void> {
  await write(path.join(pkg, 'dist', 'commands', 'implement.md'), 'implement ON\n');
  await write(path.join(variantOffDir('tdd-off', 'commands', pkg), 'implement.md'), 'implement OFF\n');
  await write(path.join(pkg, 'dist', 'commands', 'no-arm.md'), 'no-arm\n');
  await write(path.join(pkg, 'dist', 'agents', 'code.md'), 'code ON\n');
  await write(path.join(variantOffDir('tdd-off', 'agents', pkg), 'code.md'), 'code OFF\n');
  await write(path.join(skillsDir(pkg), SKILL, 'SKILL.md'), PKG_SKILL);
  // The build manifest a compliance-off machine reads: both hosts carry a tdd arm and no compliance arm.
  await write(path.join(pkg, 'dist', 'variant-axes.json'), JSON.stringify({
    version: 1,
    hosts: {
      'agents/code': { compliance: false, tdd: true, design: false },
      'commands/implement': { compliance: false, tdd: true, design: false },
    },
  }));
}

async function installOn(): Promise<void> {
  await write(installedCommand('implement'), 'implement ON\n');
  await write(installedCommand('no-arm'), 'no-arm\n');
  await write(installedAgent('code'), 'code ON\n');
}

/** The machine for a converge: tdd as given, the other switches on (the tdd axis alone moves here). */
const machine = (tdd: boolean) => ({
  switches: { ...ALL_SWITCHES_ON, tdd },
  frameworks: [] as string[],
  rulesEnabled: false,
});

const backupsOf = () => testBackups(tmp, { claudeDir, devflowDir });

async function converge(tdd: boolean, plugins: readonly PluginDefinition[] = FULL_SELECTION) {
  return convergeVariantAxes({
    claudeDir, devflowDir, ...machine(tdd), plugins, warn, packageRoot: pkg, backups: await backupsOf(),
  });
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-curation-install-'));
  expect(() => assertTempHome(tmp)).not.toThrow();
  claudeDir = path.join(tmp, 'claude');
  devflowDir = path.join(tmp, 'devflow');
  pkg = path.join(tmp, 'pkg');
  warnings = [];
  await fs.mkdir(claudeDir, { recursive: true });
  await fs.mkdir(devflowDir, { recursive: true });
  await seedPackage();
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// The install-side pieces: source order and the skill condition
// ---------------------------------------------------------------------------

describe('source order (assets.ts)', () => {
  it('tdd off puts the tdd-off directory first for commands and for agents', () => {
    expect(commandSourceDirs({ ...ALL_SWITCHES_ON, tdd: false }, pkg)).toEqual([variantOffDir('tdd-off', 'commands', pkg), path.join(pkg, 'dist', 'commands')]);
    expect(agentSourceDirs(pkg, { ...ALL_SWITCHES_ON, tdd: false })).toEqual([
      variantOffDir('tdd-off', 'agents', pkg),
      path.join(pkg, 'dist', 'agents'),
      path.join(pkg, 'src', 'assets', 'agents'),
    ]);
  });

  it('every switch on keeps the normal order, and it is the default', () => {
    expect(commandSourceDirs(ALL_SWITCHES_ON, pkg)).toEqual([path.join(pkg, 'dist', 'commands')]);
    expect(agentSourceDirs(pkg, ALL_SWITCHES_ON)).toEqual([path.join(pkg, 'dist', 'agents'), path.join(pkg, 'src', 'assets', 'agents')]);
    expect(agentSourceDirs(pkg)).toEqual(agentSourceDirs(pkg, ALL_SWITCHES_ON));
  });

  /** The tree names a machine consults, most-preferred first, spelled out by hand. */
  const CONSULTED: ReadonlyArray<readonly [VariantSwitches, readonly string[]]> = [
    [{ compliance: true, tdd: true, design: true }, []],
    [{ compliance: false, tdd: true, design: true }, ['compliance-off']],
    [{ compliance: true, tdd: false, design: true }, ['tdd-off']],
    [{ compliance: false, tdd: false, design: true }, ['compliance-tdd-off', 'compliance-off', 'tdd-off']],
  ];

  it.each(CONSULTED)('machine %j consults %j in that order, for commands and for agents', (switches, trees) => {
    expect(commandSourceDirs(switches, pkg)).toEqual([
      ...trees.map(tree => path.join(pkg, 'dist', tree, 'commands')),
      path.join(pkg, 'dist', 'commands'),
    ]);
    expect(agentSourceDirs(pkg, switches)).toEqual([
      ...trees.map(tree => path.join(pkg, 'dist', tree, 'agents')),
      path.join(pkg, 'dist', 'agents'),
      path.join(pkg, 'src', 'assets', 'agents'),
    ]);
  });

  it('the table covers each compliance and tdd state once', () => {
    expect(new Set(CONSULTED.map(([s]) => `${s.compliance}/${s.tdd}`)).size).toBe(4);
  });

  it('known-bad probe: a machine with tdd on never consults a tdd tree', () => {
    for (const [switches] of CONSULTED.filter(([s]) => s.tdd)) {
      expect(commandSourceDirs(switches, pkg).some(dir => dir.includes('tdd')), JSON.stringify(switches)).toBe(false);
      expect(agentSourceDirs(pkg, switches).some(dir => dir.includes('tdd')), JSON.stringify(switches)).toBe(false);
    }
  });

  it('variantOffDir resolves a key under its own tree', () => {
    expect(variantOffDir('tdd-off', 'agents', pkg)).toBe(path.join(pkg, 'dist', 'tdd-off', 'agents'));
    expect(variantOffDir('compliance-tdd-off', 'commands', pkg)).toBe(path.join(pkg, 'dist', 'compliance-tdd-off', 'commands'));
  });
});

describe('the skill condition (plugins.ts)', () => {
  it('the gated sets are pinned as independent literals', () => {
    expect([...TDD_GATED_SKILLS]).toEqual(['test-driven-development']);
    expect(Object.keys(AXIS_GATED_SKILLS).sort()).toEqual([...VARIANT_AXES].sort());
    expect(AXIS_GATED_SKILLS.compliance).toEqual([]);
  });

  it('omitGatedSkills drops the tdd skill with tdd off, and returns the map itself with every switch on', () => {
    const map = new Map([['test-driven-development', 'devflow-core-skills'], ['git', 'devflow-core-skills']]);
    expect([...omitGatedSkills(map, { ...ALL_SWITCHES_ON, tdd: false }).keys()]).toEqual(['git']);
    expect(omitGatedSkills(map, ALL_SWITCHES_ON)).toBe(map);
    expect([...omitGatedSkills(map, { ...ALL_SWITCHES_ON, compliance: false }).keys()], 'compliance gates no skill').toEqual([
      'test-driven-development', 'git',
    ]);
    expect([...map.keys()], 'the input is never mutated').toEqual(['test-driven-development', 'git']);
  });
});

// ---------------------------------------------------------------------------
// installViaFileCopy honours the switch (AC-139, AC-148)
// ---------------------------------------------------------------------------

describe('installViaFileCopy honours the tdd switch', () => {
  const noopSpinner: Spinner = { start() {}, stop() {}, message() {} };
  const plugin = (name: string): PluginDefinition => {
    const found = DEVFLOW_PLUGINS.find(p => p.name === name);
    if (found === undefined) throw new Error(`no such plugin: ${name}`);
    return found;
  };
  const selection = (): PluginDefinition[] => [plugin('devflow-core-skills'), plugin('devflow-implement')];

  async function install(tdd: boolean, isPartialInstall = false, plugins = selection()) {
    return installViaFileCopy({
      switches: { ...ALL_SWITCHES_ON, tdd },
      plugins,
      effectivePlugins: plugins,
      claudeDir,
      devflowDir,
      skillsMap: buildScopedSkillsMap(plugins),
      agentsMap: buildAssetMaps(plugins).agentsMap,
      isPartialInstall,
      spinner: noopSpinner,
      warn,
      backups: await backupsOf(),
    });
  }

  const real = (...segments: string[]): Promise<string> => read(path.join(ROOT, ...segments));

  it('tdd off installs the tdd-off variant of an agent that has one, and no test-driven-development skill', async () => {
    const report = await install(false);

    expect(await read(installedCommand('implement'))).toBe(await real('dist', 'commands', 'implement.md'));
    expect(await read(installedAgent('code'))).toBe(await real('dist', 'tdd-off', 'agents', 'code.md'));
    expect(await exists(installedSkill()), 'the skill has no reader with tdd off').toBe(false);
    expect(await exists(path.join(claudeDir, 'skills', 'devflow:git')), 'every other skill still installs').toBe(true);
    expect(report.removedSkills, 'a machine condition is not reported as a deselection').toEqual([]);
    expect(report.dormantShadows).toEqual([]);
  });

  it('the selective uninstall re-copy takes the variant of the saved tdd switch', async () => {
    const retained = selection();
    await write(path.join(devflowDir, 'manifest.json'), JSON.stringify({
      version: '3.5.0',
      plugins: retained.map(p => p.name),
      scope: 'user',
      features: { ambient: true, memory: false, tdd: false },
      installedAt: 'x',
      updatedAt: 'x',
    }));

    await refreshRetainedCommandsAndAgents({ claudeDir, devflowDir, retained, retiredAgents: ['code-fix'] });

    expect(await read(installedAgent('code'))).toBe(await real('dist', 'tdd-off', 'agents', 'code.md'));
  });

  it('tdd on installs the tdd-on variant and the skill', async () => {
    await install(true);

    expect(await read(installedCommand('implement'))).toBe(await real('dist', 'commands', 'implement.md'));
    expect(await read(installedAgent('code'))).toBe(await real('dist', 'agents', 'code.md'));
    expect(await exists(installedSkill())).toBe(true);
  });

  it('tdd does not change the design-on Evaluate file', async () => {
    await install(false);

    expect(await exists(path.join(variantOffDir('tdd-off', 'agents', ROOT), 'evaluate.md'))).toBe(false);
    expect(await read(installedAgent('evaluate'))).toBe(await real('dist', 'agents', 'evaluate.md'));
  });

  it('a full install with tdd off removes a skill copy a tdd-on install left behind', async () => {
    await install(true);
    expect(await exists(installedSkill())).toBe(true);

    await install(false);

    expect(await exists(installedSkill())).toBe(false);
    expect(await read(installedAgent('code'))).toBe(await real('dist', 'tdd-off', 'agents', 'code.md'));
  });

  it('a partial install with tdd off skips the skill but never removes it: that is the converge\'s job', async () => {
    await install(true);

    await install(false, true);

    expect(await exists(installedSkill()), 'removal on a partial install belongs to the converge').toBe(true);
    const converged = await convergeVariantAxes({
      claudeDir, devflowDir, ...machine(false), plugins: selection(), warn, backups: await backupsOf(),
    });
    expect(converged.tddSkill).toBe('removed');
    expect(await exists(installedSkill())).toBe(false);
  });

  it('known-bad probe: a tdd-on install is not the tdd-off bytes (the comparison is not vacuous)', async () => {
    await install(true);
    expect(await read(installedAgent('code'))).not.toBe(await real('dist', 'tdd-off', 'agents', 'code.md'));
  });
});

// ---------------------------------------------------------------------------
// The converge with compliance on: the files
// ---------------------------------------------------------------------------

describe('convergeVariantAxes on the tdd axis: installed prompts', () => {
  it('tdd off rewrites the installed commands and agents that have a variant (AC-139)', async () => {
    await installOn();

    const result = await converge(false);

    expect(result.converged).toBe(true);
    expect(await read(installedCommand('implement'))).toBe('implement OFF\n');
    expect(await read(installedAgent('code'))).toBe('code OFF\n');
    expect(result.commandsRewritten).toEqual(['implement.md']);
    expect(result.agentsRewritten).toEqual(['code.md']);
    expect(warnings).toEqual([]);
  });

  it('tdd on restores them from the normal source order (AC-140)', async () => {
    await write(installedCommand('implement'), 'implement OFF\n');
    await write(installedAgent('code'), 'code OFF\n');

    const result = await converge(true);

    expect(result.converged).toBe(true);
    expect(await read(installedCommand('implement'))).toBe('implement ON\n');
    expect(await read(installedAgent('code'))).toBe('code ON\n');
  });

  it('tdd on prefers dist/agents over the src fallback for the restored agent', async () => {
    await write(path.join(pkg, 'src', 'assets', 'agents', 'code.md'), 'code SRC\n');
    await write(installedAgent('code'), 'code OFF\n');

    await converge(true);

    expect(await read(installedAgent('code'))).toBe('code ON\n');
  });

  it('rewrites only files that are already installed: a roster entry with no installed copy stays absent (AC-143, AC-147)', async () => {
    await write(installedCommand('implement'), 'implement ON\n');
    // The agent is in the roster and was never installed (another plugin's).
    expect(await exists(installedAgent('code'))).toBe(false);

    const result = await converge(false);

    expect(result.notInstalled).toBe(1);
    expect(result.agentsRewritten).toEqual([]);
    expect(await exists(installedAgent('code'))).toBe(false);
    expect(await exists(path.join(claudeDir, 'agents', 'devflow'))).toBe(false);
  });

  it('leaves a host with no variant alone: it is not in the roster, so it is never read or written', async () => {
    await installOn();
    const before = await fs.stat(installedCommand('no-arm'));

    await converge(false);

    expect(await read(installedCommand('no-arm'))).toBe('no-arm\n');
    expect((await fs.stat(installedCommand('no-arm'))).mtimeMs).toBe(before.mtimeMs);
  });

  it('skips a byte-identical file: a second run rewrites nothing and says so (AC-147)', async () => {
    await installOn();
    await converge(false);
    const settled = await fs.stat(installedCommand('implement'));

    const second = await converge(false);

    expect(second.commandsRewritten).toEqual([]);
    expect(second.agentsRewritten).toEqual([]);
    expect(second.unchanged).toBe(2);
    expect((await fs.stat(installedCommand('implement'))).mtimeMs).toBe(settled.mtimeMs);
  });

  it('known-bad probe: a hand-edited installed file is NOT mistaken for the variant and is healed', async () => {
    await write(installedCommand('implement'), 'implement OFF\n// edited by hand\n');

    const result = await converge(false);

    expect(result.commandsRewritten).toEqual(['implement.md']);
    expect(await read(installedCommand('implement'))).toBe('implement OFF\n');
  });

  it('writes atomically: no temporary file survives and the installed permission mode is kept', async () => {
    await installOn();
    await fs.chmod(installedAgent('code'), 0o640);

    await converge(false);

    expect((await fs.stat(installedAgent('code'))).mode & 0o777).toBe(0o640);
    for (const dir of [path.join(claudeDir, 'commands', 'devflow'), path.join(claudeDir, 'agents', 'devflow')]) {
      expect((await fs.readdir(dir)).filter(name => name.includes('.tmp')), `temp files in ${dir}`).toEqual([]);
    }
  });

  it('converges the roster of a kind in sorted order and ignores names that are not flat lowercase markdown', async () => {
    for (const bad of ['UPPER.md', 'notes.txt', '.hidden.md', 'two words.md']) {
      await write(path.join(variantOffDir('tdd-off', 'commands', pkg), bad), 'junk OFF\n');
      await write(installedCommand(bad.replace(/\.md$/, '')), 'junk ON\n');
    }
    await installOn();

    const result = await converge(false);

    expect(result.commandsRewritten).toEqual(['implement.md']);
    expect(await read(path.join(claudeDir, 'commands', 'devflow', 'UPPER.md'))).toBe('junk ON\n');
  });

  it('bounds the roster: more entries than the cap are not all converged', async () => {
    for (let i = 0; i < MAX_CURATION_ROSTER + 3; i++) {
      const name = `cmd-${String(i).padStart(4, '0')}`;
      await write(path.join(variantOffDir('tdd-off', 'commands', pkg), `${name}.md`), 'OFF\n');
      await write(installedCommand(name), 'ON\n');
    }

    const result = await converge(false);

    expect(result.commandsRewritten.length).toBeLessThanOrEqual(MAX_CURATION_ROSTER);
    expect(warnings.some(w => w.includes('exceed the bound'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The converge with compliance on: agent overrides (D-AGENT-OVERRIDE-CARRY)
// ---------------------------------------------------------------------------

describe('convergeVariantAxes on the tdd axis: agent model and effort overrides', () => {
  /** An agent file: frontmatter with the given model and effort (null: no effort line), then the variant body. */
  const agentText = (variant: 'ON' | 'OFF', model = 'sonnet', effort: string | null = 'high'): string =>
    `---\nname: Code\nmodel: ${model}\n${effort === null ? '' : `effort: ${effort}\n`}---\n\nbody ${variant}\n`;
  const routedAgentText = (variant: 'ON' | 'OFF') => agentText(variant, 'grok\nprovider: grok', 'low');
  const relayVersion = PINNED_RELAY_VERSION;
  const relayProof = { ok: true, value: { version: relayVersion, relayClass: 'capable' } } as const;
  const catalogTtlMs = 24 * 60 * 60 * 1000;
  const proxyState = () => path.join(devflowDir, 'proxy.json');

  async function seedCarryCatalog(owner: RoutingProviderId, age = 0) {
    const payload = JSON.stringify(modelPayload([modelRow(owner, 'grok')]));
    await writeCache(modelCacheDir(devflowDir), `external-models-v2-${relayVersion}`, payload, catalogTtlMs, Date.now() - age);
    await write(proxyState(), '{"enabled":true,"port":49123}');
  }

  beforeEach(async () => {
    await write(path.join(pkg, 'dist', 'agents', 'code.md'), agentText('ON'));
    await write(path.join(variantOffDir('tdd-off', 'agents', pkg), 'code.md'), agentText('OFF'));
  });

  it.each([
    ['a stale exact catalog', catalogTtlMs + 1, true, true],
    ['no listener', 0, false, true],
    ['the proxy off at reapply', catalogTtlMs + 1, true, false],
  ] as const)('carries the installed pair before reapply with %s', async (_case, age, listener, proxyEnabled) => {
    await seedCarryCatalog('grok', age);
    vi.spyOn(relayIdentity, 'verifyRelayIdentity').mockResolvedValue(listener ? relayProof : { ok: false, error: 'absent' });
    await write(installedAgent('code'), routedAgentText('ON'));
    expect(await saveAgentMapping(devflowDir, { version: 1, agents: {
      code: { model: 'grok', provider: 'grok', effort: 'low' },
    } })).toEqual({ ok: true, value: undefined });

    expect((await converge(false)).agentsRewritten).toEqual(['code.md']);
    expect(await read(installedAgent('code'))).toBe(routedAgentText('OFF'));
    expect(warnings).toEqual([]);

    if (!proxyEnabled) await write(proxyState(), '{"enabled":false,"port":49123}');
    const result = await reapplyAgentMapping({
      installDir: path.dirname(installedAgent('code')), devflowDir, proxyEnabled,
      agentSourceDirs: [variantOffDir('tdd-off', 'agents', pkg)],
    });

    expect(result.failed).toEqual([]);
    expect(result.updatedModel).toEqual(proxyEnabled ? [] : ['code']);
    expect(await read(installedAgent('code'))).toBe(proxyEnabled ? routedAgentText('OFF') : agentText('OFF'));
  });

  it.each([['grok', true], ['gemini', false]] as const)(
    'uses the exact catalog when %s owns the installed bare model', async (owner, keepsPair) => {
      await seedCarryCatalog(owner);
      vi.spyOn(relayIdentity, 'verifyRelayIdentity').mockResolvedValue(relayProof);
      await write(installedAgent('code'), routedAgentText('ON'));

      expect((await converge(false)).agentsRewritten).toEqual(['code.md']);

      expect(await read(installedAgent('code'))).toBe(keepsPair ? routedAgentText('OFF') : agentText('OFF'));
      expect(warnings).toEqual(keepsPair ? [] : [expect.stringContaining('mismatch for "code.md"')]);
    },
  );

  it.each([['unproven', false, true], ['agreed', true, true], ['mismatch', true, false]] as const)(
    'preserves the Track MCP stamp when its installed pair is %s', async (kind, listener, keepsPair) => {
      const shipped = '---\nname: Track\nmodel: haiku\neffort: medium\ntools: ["Bash", "Read", "Write", "ToolSearch"]\n---\n';
      const routed = shipped.replace('model: haiku\neffort: medium', 'model: grok\nprovider: grok\neffort: low');
      const stamp = (text: string) => text.replace('"ToolSearch"]', '"ToolSearch", "mcp__linear"]');
      await write(path.join(pkg, 'dist', 'variant-axes.json'), JSON.stringify({ version: 1, hosts: {
        'agents/track': { compliance: true, tdd: false, design: false },
      } }));
      await write(path.join(variantOffDir('compliance-off', 'agents', pkg), 'track.md'), shipped + 'OFF\n');
      await seedCarryCatalog(kind === 'agreed' ? 'grok' : 'gemini');
      vi.spyOn(relayIdentity, 'verifyRelayIdentity').mockResolvedValue(listener ? relayProof : { ok: false, error: 'absent' });
      await write(installedAgent('track'), stamp(routed) + 'ON\n');

      const result = await convergePromptVariants({ claudeDir, devflowDir, packageRoot: pkg, warn, plugins: FULL_SELECTION,
        switches: { ...ALL_SWITCHES_ON, compliance: false } });

      expect(result.converged).toBe(true);
      expect(result.agentsRewritten).toEqual(['track.md']);
      expect(await read(installedAgent('track'))).toBe(stamp(keepsPair ? routed : shipped) + 'OFF\n');
      expect(warnings).toEqual(keepsPair ? [] : [expect.stringContaining('mismatch for "track.md"')]);
    },
  );

  it.each([true, false])('a no-op converge (tdd %s) with an override installed writes no agent file and reports none rewritten', async (tdd) => {
    const variant = tdd ? 'ON' : 'OFF';
    await write(installedAgent('code'), agentText(variant, 'opus', 'low'));
    await converge(tdd); // settles the skill, the one other thing a converge installs or removes
    const before = await fs.stat(installedAgent('code'));

    const result = await converge(tdd);

    expect(result.converged).toBe(true);
    expect(result.agentsRewritten).toEqual([]);
    expect(result.unchanged).toBe(1);
    expect(await read(installedAgent('code'))).toBe(agentText(variant, 'opus', 'low'));
    expect((await fs.stat(installedAgent('code'))).ino, 'an atomic rewrite would have replaced the inode').toBe(before.ino);
    expect(describeVariantConverge(result, 'tdd', tdd), 'a no-op prints nothing').toBeNull();
    expect(warnings).toEqual([]);
  });

  it('a real switch writes the other variant with the override already on it: no intermediate default is ever on disk', async () => {
    await write(installedAgent('code'), agentText('ON', 'opus', 'low'));

    const off = await converge(false);

    // Read straight after the converge, before any reapplyAgentMapping: the shipped sonnet/high never lands.
    expect(off.agentsRewritten).toEqual(['code.md']);
    expect(await read(installedAgent('code'))).toBe(agentText('OFF', 'opus', 'low'));

    const back = await converge(true);

    expect(back.agentsRewritten).toEqual(['code.md']);
    expect(await read(installedAgent('code'))).toBe(agentText('ON', 'opus', 'low'));
  });

  it('an override that removes the effort ("inherit") survives a real switch and a following no-op', async () => {
    await write(installedAgent('code'), agentText('ON', 'opus', null));

    await converge(false);
    expect(await read(installedAgent('code'))).toBe(agentText('OFF', 'opus', null));

    const again = await converge(false);
    expect(again.agentsRewritten).toEqual([]);
  });

  it('with no override the behaviour is unchanged: the variant\'s own bytes are installed, then left alone', async () => {
    await write(installedAgent('code'), agentText('ON'));

    const off = await converge(false);

    expect(off.agentsRewritten).toEqual(['code.md']);
    expect(await read(installedAgent('code'))).toBe(agentText('OFF'));
    const again = await converge(false);
    expect(again.agentsRewritten).toEqual([]);
    expect(again.unchanged).toBe(1);
  });

  it('known-bad probe: an installed effort that is not an effort level is not carried, so the variant\'s own effort installs', async () => {
    await write(installedAgent('code'), agentText('ON', 'opus', 'turbo'));

    await converge(false);

    expect(await read(installedAgent('code'))).toBe(agentText('OFF'));
  });

  it('commands are never given an agent\'s frontmatter carry', async () => {
    await write(path.join(pkg, 'dist', 'commands', 'implement.md'), '---\nmodel: sonnet\n---\n\nimplement ON\n');
    await write(path.join(variantOffDir('tdd-off', 'commands', pkg), 'implement.md'), '---\nmodel: sonnet\n---\n\nimplement OFF\n');
    await write(installedCommand('implement'), '---\nmodel: opus\n---\n\nimplement ON\n');

    await converge(false);

    expect(await read(installedCommand('implement'))).toBe('---\nmodel: sonnet\n---\n\nimplement OFF\n');
  });
});

// ---------------------------------------------------------------------------
// The converge with compliance on: failure handling (AC-146)
// ---------------------------------------------------------------------------

describe('convergeVariantAxes on the tdd axis: failures only warn (AC-146)', () => {
  it('one unreadable installed file warns and fails the result, while every other file and the skill still converge', async () => {
    await installOn();
    // A directory where the installed command should be: readFile fails with EISDIR.
    await fs.rm(installedCommand('implement'));
    await fs.mkdir(installedCommand('implement'));
    await write(path.join(installedSkill(), 'SKILL.md'), 'stale skill\n');

    const result = await converge(false);

    expect(result.converged).toBe(false);
    expect(warnings.some(w => w.includes('commands/implement.md'))).toBe(true);
    expect(await read(installedAgent('code')), 'the next file is still converged').toBe('code OFF\n');
    expect(result.tddSkill, 'the skill step still runs after a failed prompt').toBe('removed');
    expect(await exists(installedSkill())).toBe(false);
  });

  it('refuses an oversized source before it carries the installed pair', async () => {
    const installed = '---\nmodel: grok:grok\nprovider: grok\n---\n';
    await write(installedAgent('code'), installed);
    await write(path.join(pkg, 'dist', 'agents', 'code.md'), 'x'.repeat(1024 * 1024 + 1));
    expect((await converge(true)).converged).toBe(false);
    expect(await read(installedAgent('code'))).toBe(installed);
    expect(warnings.join('\n')).toContain('no source for agents/code.md');
  });

  it('a roster file with no readable source warns and is left as it is', async () => {
    await write(installedAgent('code'), 'code OFF\n');
    await fs.rm(path.join(pkg, 'dist', 'agents', 'code.md'));

    const result = await converge(true);

    expect(result.converged).toBe(false);
    expect(await read(installedAgent('code'))).toBe('code OFF\n');
    expect(warnings.some(w => w.includes('no source for agents/code.md'))).toBe(true);
  });

  it('a relative claudeDir is refused with a warning and nothing is written', async () => {
    await installOn();

    const result = await convergeVariantAxes({
      claudeDir: 'relative/claude', devflowDir, ...machine(false), plugins: FULL_SELECTION, warn, packageRoot: pkg,
      backups: await backupsOf(),
    });

    expect(result.converged).toBe(false);
    expect(warnings[0]).toContain('not an absolute path');
    expect(await read(installedCommand('implement'))).toBe('implement ON\n');
  });

  it('an absent tdd-off tree warns for both kinds and touches nothing', async () => {
    await installOn();
    await fs.rm(path.join(pkg, 'dist', 'tdd-off'), { recursive: true });

    const result = await converge(false);

    expect(result.converged).toBe(false);
    expect(warnings.filter(w => w.includes('no commands variants') || w.includes('no agents variants'))).toHaveLength(2);
    expect(await read(installedCommand('implement'))).toBe('implement ON\n');
    expect(await read(installedAgent('code'))).toBe('code ON\n');
  });
});

// ---------------------------------------------------------------------------
// The converge with compliance on: the tdd-gated skill (AC-148)
// ---------------------------------------------------------------------------

describe('convergeVariantAxes on the tdd axis: the test-driven-development skill', () => {
  const sourceSkill = (): Promise<string> => read(path.join(skillsDir(pkg), SKILL, 'SKILL.md'));

  it('tdd on installs the skill when the selection requires it (AC-140)', async () => {
    const result = await converge(true);

    expect(result.tddSkill).toBe('installed');
    expect(await read(path.join(installedSkill(), 'SKILL.md'))).toBe(await sourceSkill());
  });

  it('tdd off removes the installed skill, and does it again as a no-op (AC-141)', async () => {
    await converge(true);

    const off = await converge(false);
    expect(off.tddSkill).toBe('removed');
    expect(await exists(installedSkill())).toBe(false);

    expect((await converge(false)).tddSkill).toBe('unchanged');
  });

  it('known-bad probe: tdd on does NOT add the skill to a selection that never carried it (AC-143)', async () => {
    expect(skillsOf([WITHOUT_SKILL]).has(SKILL)).toBe(false);

    const result = await converge(true, [WITHOUT_SKILL]);

    expect(result.tddSkill).toBe('not-selected');
    expect(await exists(installedSkill())).toBe(false);
    expect(await fs.readdir(path.join(claudeDir, 'skills')), 'the compliance skill is the only one a converge installs').toEqual(['devflow:compliance']);
  });

  it('an identical installed skill is reported unchanged and its files are not touched', async () => {
    await converge(true);
    const before = await fs.stat(path.join(installedSkill(), 'SKILL.md'));

    const again = await converge(true);

    expect(again.tddSkill).toBe('unchanged');
    expect((await fs.stat(path.join(installedSkill(), 'SKILL.md'))).mtimeMs).toBe(before.mtimeMs);
  });

  it('a drifted installed skill is replaced whole and leaves no staging directory behind', async () => {
    await write(path.join(installedSkill(), 'SKILL.md'), 'drifted\n');
    await write(path.join(installedSkill(), 'EXTRA.md'), 'a stray file\n');

    const result = await converge(true);

    expect(result.tddSkill).toBe('installed');
    expect(await read(path.join(installedSkill(), 'SKILL.md'))).toBe(await sourceSkill());
    expect(await exists(path.join(installedSkill(), 'EXTRA.md'))).toBe(false);
    expect((await fs.readdir(claudeDir)).filter(name => name.startsWith('.devflow-curation-'))).toEqual([]);
  });

  it('the skill source is the injected package root\'s, never the running package\'s', async () => {
    const result = await converge(true);

    expect(result.tddSkill).toBe('installed');
    const text = await read(path.join(installedSkill(), 'SKILL.md'));
    expect(text).toBe(PKG_SKILL);
    expect(
      text,
      'non-vacuity: the running package ships a different test-driven-development',
    ).not.toBe(await read(path.join(skillsDir(ROOT), SKILL, 'SKILL.md')));
  });

  it('an injected root with no skill source fails the skill step naming that root, and never falls back to the running package', async () => {
    await fs.rm(path.join(skillsDir(pkg), SKILL), { recursive: true });

    const result = await converge(true);

    expect(result.tddSkill).toBe('failed');
    expect(result.converged).toBe(false);
    expect(warnings.some(w => w.includes(skillsDir(pkg)))).toBe(true);
    expect(await exists(installedSkill())).toBe(false);
  });

  it('a valid shadow is what the toggle installs, exactly as the install installs it', async () => {
    await write(path.join(devflowDir, 'skills', SKILL, 'SKILL.md'), 'my own test-driven-development\n');

    const result = await converge(true);

    expect(result.tddSkill).toBe('installed');
    expect(await read(path.join(installedSkill(), 'SKILL.md'))).toBe('my own test-driven-development\n');
  });

  it('an invalid shadow (no SKILL.md) installs the shipped source instead', async () => {
    await write(path.join(devflowDir, 'skills', SKILL, 'notes.md'), 'not a skill\n');

    await converge(true);

    expect(await read(path.join(installedSkill(), 'SKILL.md'))).toBe(await sourceSkill());
  });

  it('under tdd off a shadow is dormant: the installed skill goes, the shadow stays, and enabling brings it back', async () => {
    const shadow = path.join(devflowDir, 'skills', SKILL, 'SKILL.md');
    await write(shadow, 'my own test-driven-development\n');
    await converge(true);

    await converge(false);
    expect(await exists(installedSkill())).toBe(false);
    expect(await read(shadow), 'a shadow is user content and is never deleted').toBe('my own test-driven-development\n');

    await converge(true);
    expect(await read(path.join(installedSkill(), 'SKILL.md'))).toBe('my own test-driven-development\n');
  });
});

// ---------------------------------------------------------------------------
// The toggle: version skew and the manifest (AC-145)
// ---------------------------------------------------------------------------

describe('variantToggleSkew (AC-145)', () => {
  it('names nothing when the installed and running versions agree', () => {
    expect(variantToggleSkew('3.3.0', '3.3.0', 'tdd', false)).toBeNull();
  });

  it('names both versions, the variant and the remedy when they differ', () => {
    const message = variantToggleSkew('3.2.0', '3.3.0', 'tdd', true);
    expect(message).toContain('3.2.0');
    expect(message).toContain('3.3.0');
    expect(message).toContain('tdd-on');
    expect(message).toContain('devflow init');
    expect(variantToggleSkew('3.2.0', '3.3.0', 'tdd', false)).toContain('tdd-off');
  });

  it('known-bad probe: an unreadable running version is skew, never a match', () => {
    expect(variantToggleSkew('3.3.0', null, 'tdd', false)).toContain('devflow init');
  });

  it('prints an installed version with its control characters replaced', () => {
    // The manifest check on `version` is only that it is truthy, so a hand-edited
    // file can put terminal escapes and a newline in it. The escapes are written
    // as source escapes: tests/guards/no-control-bytes.test.ts forbids raw bytes.
    const message = variantToggleSkew('3.2.0\u001b[31m\u0007\n', '3.3.0', 'tdd', true);
    expect(message).toContain('devflow 3.2.0?[31m??');
    expect([...(message ?? '')].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)).toBe(false);
  });
});

describe('applyVariantToggle on the tdd axis', () => {
  /** The manifest as the toggle's caller leaves it: the tdd switch is already written to the value being toggled to. */
  async function writeManifest(version: string, plugins: readonly string[], tdd: boolean): Promise<void> {
    await write(path.join(devflowDir, 'manifest.json'), JSON.stringify({
      version,
      plugins,
      scope: 'user',
      features: { ambient: false, memory: false, hud: false, knowledge: true, tdd, rules: false },
      installedAt: '2026-10-10T00:00:00.000Z',
      updatedAt: '2026-10-10T00:00:00.000Z',
    }));
  }

  const toggle = async (tdd: boolean, runningVersion: string | null) =>
    applyVariantToggle({
      claudeDir, devflowDir, axis: 'tdd', enabled: tdd, runningVersion, warn, packageRoot: pkg, backups: await backupsOf(),
    });

  it('without a readable manifest it skips and says to run init', async () => {
    await installOn();

    const outcome = await toggle(false, '3.3.0');

    expect(outcome.kind).toBe('skipped');
    if (outcome.kind !== 'skipped') return;
    expect(outcome.reason).toBe('no-manifest');
    expect(outcome.message).toContain('devflow init');
    expect(await read(installedCommand('implement'))).toBe('implement ON\n');
  });

  it('a manifest from another version skips the converge and leaves every installed file as it was (AC-145)', async () => {
    await writeManifest('3.2.0', ['devflow-core-skills'], false);
    await installOn();

    const outcome = await toggle(false, '3.3.0');

    expect(outcome.kind).toBe('skipped');
    if (outcome.kind !== 'skipped') return;
    expect(outcome.reason).toBe('version-skew');
    expect(outcome.message).toContain('Run `devflow init`');
    expect(await read(installedCommand('implement'))).toBe('implement ON\n');
    expect(await read(installedAgent('code'))).toBe('code ON\n');
  });

  it('a matching version converges, using the manifest\'s plugin selection for the skill', async () => {
    const withSkill = DEVFLOW_PLUGINS.filter(plugin => skillsOf([plugin]).has(SKILL)).map(plugin => plugin.name);
    await writeManifest('3.3.0', withSkill, false);
    await installOn();
    await converge(true);
    expect(await exists(installedSkill())).toBe(true);

    const outcome = await toggle(false, '3.3.0');

    expect(outcome.kind).toBe('converged');
    if (outcome.kind !== 'converged') return;
    expect(outcome.result.commandsRewritten).toEqual(['implement.md']);
    expect(outcome.result.tddSkill).toBe('removed');
    expect(await read(installedCommand('implement'))).toBe('implement OFF\n');
  });

  it('a manifest whose plugins do not require the skill never gets it on enable (AC-143)', async () => {
    await writeManifest('3.3.0', [WITHOUT_SKILL.name], true);
    await write(installedCommand('implement'), 'implement OFF\n');

    const outcome = await toggle(true, '3.3.0');

    expect(outcome.kind).toBe('converged');
    expect(await exists(installedSkill())).toBe(false);
    expect(await read(installedCommand('implement'))).toBe('implement ON\n');
  });
});

describe('applyVariantToggle with a saved agent override (D-AGENT-OVERRIDE-CARRY)', () => {
  const agent = (variant: 'ON' | 'OFF', model: string, effort: string): string =>
    `---\nname: Code\nmodel: ${model}\neffort: ${effort}\n---\n\nbody ${variant}\n`;

  beforeEach(async () => {
    await write(path.join(pkg, 'dist', 'agents', 'code.md'), agent('ON', 'sonnet', 'high'));
    await write(path.join(variantOffDir('tdd-off', 'agents', pkg), 'code.md'), agent('OFF', 'sonnet', 'high'));
    await write(path.join(devflowDir, 'manifest.json'), JSON.stringify({
      version: '3.3.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      // Tdd is already off: the switch is written before the toggle, and both tests toggle it off.
      features: { ambient: false, memory: false, hud: false, knowledge: true, tdd: false, rules: false },
      installedAt: '2026-10-10T00:00:00.000Z',
      updatedAt: '2026-10-10T00:00:00.000Z',
    }));
    await saveAgentMapping(devflowDir, { version: 1, agents: { code: { model: 'opus', effort: 'low' } } });
  });

  const toggle = async (tdd: boolean) =>
    applyVariantToggle({
      claudeDir, devflowDir, axis: 'tdd', enabled: tdd, runningVersion: '3.3.0', warn, packageRoot: pkg, backups: await backupsOf(),
    });

  it('a no-op toggle writes no agent file, reports none rewritten and does not reach for the reapply', async () => {
    await write(installedAgent('code'), agent('OFF', 'opus', 'low'));
    const before = await fs.stat(installedAgent('code'));

    const outcome = await toggle(false);

    expect(outcome.kind).toBe('converged');
    if (outcome.kind !== 'converged') return;
    expect(outcome.result.agentsRewritten).toEqual([]);
    expect(outcome.agentMappingReapplied).toBe(false);
    expect(describeVariantConverge(outcome.result, 'tdd', false)).toBeNull();
    expect((await fs.stat(installedAgent('code'))).ino).toBe(before.ino);
    expect(warnings).toEqual([]);
  });

  it('a real toggle leaves the saved override on the file, and the reapply that follows finds nothing to change', async () => {
    await write(installedAgent('code'), agent('ON', 'opus', 'low'));

    const outcome = await toggle(false);

    expect(outcome.kind).toBe('converged');
    if (outcome.kind !== 'converged') return;
    expect(outcome.result.agentsRewritten).toEqual(['code.md']);
    expect(outcome.agentMappingReapplied).toBe(true);
    expect(await read(installedAgent('code'))).toBe(agent('OFF', 'opus', 'low'));
    expect(warnings).toEqual([]);
  });
});

describe('describeVariantConverge and readRunningVersion', () => {
  const base: ConvergeCurationVariantsResult = {
    converged: true, commandsRewritten: [], agentsRewritten: [], unchanged: 0, notInstalled: 0,
    tddSkill: 'unchanged',
  };

  it('says nothing when nothing changed, so a no-op toggle prints nothing', () => {
    expect(describeVariantConverge(base, 'tdd', false)).toBeNull();
    expect(describeVariantConverge({ ...base, tddSkill: 'not-selected' }, 'tdd', true)).toBeNull();
  });

  it('names the test-driven-development skill change', () => {
    expect(describeVariantConverge({ ...base, tddSkill: 'removed' }, 'tdd', false)).toBe(
      'the test-driven-development skill removed');
    expect(describeVariantConverge({ ...base, tddSkill: 'installed' }, 'tdd', true)).toBe(
      'the test-driven-development skill installed');
  });

  it('counts the rewritten prompts and names the skill change', () => {
    const line = describeVariantConverge(
      { ...base, commandsRewritten: ['a.md', 'b.md'], agentsRewritten: ['c.md'], tddSkill: 'removed' }, 'tdd', false);
    expect(line).toBe('2 command(s) and 1 agent(s) rewritten for the tdd-off variant; the test-driven-development skill removed');
  });

  it('reads the package version, and null when package.json is missing or holds none', async () => {
    expect(await readRunningVersion(ROOT)).toMatch(/^\d+\.\d+\.\d+/);
    expect(await readRunningVersion(path.join(tmp, 'nowhere'))).toBeNull();
    await write(path.join(tmp, 'novers', 'package.json'), '{"name":"x"}');
    expect(await readRunningVersion(path.join(tmp, 'novers'))).toBeNull();
  });
});
