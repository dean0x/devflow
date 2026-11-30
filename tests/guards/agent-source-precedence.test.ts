/**
 * Agent-source precedence guard.
 *
 * The dist-first agent-resolution policy has exactly one owner: `agentSourceDirs()`
 * in src/core/assets.ts, which returns the source directories MOST-PREFERRED FIRST.
 * Three consumers read that order — the installer's first-hit-wins resolve,
 * `loadShippedAgentDefaults`'s first-wins merge, and the test harness's
 * `resolveAgentSource`. This guard pins that they AGREE: fed the same directory
 * list, every registry agent resolves out of the same tree in all of them.
 *
 * Order is invisible to the type system: both consumers take the same list of
 * strings, so a site that spells the policy least-preferred-first still compiles
 * and silently inverts the answer. Only a cross-consumer agreement assertion
 * catches that, and only a reversed-list probe proves the assertion is not
 * order-blind.
 *
 * Every fixture is derived from the real agent files rather than
 * hand-authored, so the tree the assertions run against is a shape the runtime
 * actually produces.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs, existsSync } from 'fs';
import * as os from 'os';
import * as path from 'path';

import { installViaFileCopy } from '../../src/targets/claude-code/installer.js';
import { ALL_SWITCHES_ON } from '../../src/core/curation-variants.js';
import { convergeTrackerArtifacts } from '../../src/targets/claude-code/tracker-install.js';
import { loadShippedAgentDefaults } from '../../src/core/agent-models.js';
import { agentSourceDirs, agentsDir, commandSourceDirs, compiledAgentsDir, type AgentSourceDirs } from '../../src/core/assets.js';
import { readFrontmatterEffort, readFrontmatterModel, stampAgentTools } from '../../src/core/agent-frontmatter.js';
import { TRACKER_MCP_SERVERS_DEFAULT, trackerServerTools } from '../../src/core/tracker.js';
import { isTrackerStampedAgent } from '../../src/targets/claude-code/tracker-servers.js';
import { buildAssetMaps, getAllAgentNames } from '../../src/core/plugins.js';
import type { PluginDefinition } from '../../src/core/plugins.js';
import { resolveAgentSource, splitFrontmatter, testBackups } from '../helpers.js';

const spinner = { start: () => {}, stop: () => {}, message: () => {} };

/** Every registry agent, installed by a single synthetic plugin. */
const ALL_AGENTS = getAllAgentNames();

/** Agents the real build compiles into the dist tree — the dist-wins population. */
const COMPILED_AGENTS = ALL_AGENTS.filter(
  name => existsSync(path.join(compiledAgentsDir(), `${name}.md`)),
);

/** Sentinel models: distinct, both valid model names. */
const DIST_MODEL = 'opus';
const SRC_MODEL = 'haiku';

function fixturePlugin(): PluginDefinition {
  return {
    name: 'devflow-test-agent-precedence',
    description: 'Test fixture for agent-source precedence',
    commands: [],
    agents: [...ALL_AGENTS],
    skills: [],
    requires: [],
    optional: false,
    rules: [],
  };
}

/**
 * Install every registry agent into a fresh claude dir and return the installed
 * content keyed by agent name.
 *
 * Two writers, because the registry has two agent OWNERS (D-TRACKER-AGENT-OWNER):
 * the installer's copy loop writes every agent but the Tracker agent, and
 * `convergeTrackerArtifacts` writes that one. Both are handed the SAME injected
 * directory list, which is the point — the precedence policy has one owner, so an
 * agent resolved by the second writer must land out of the same tree as the rest,
 * and dropping it from this population instead would retire exactly that coverage.
 */
async function installAll(root: string, dirs?: AgentSourceDirs): Promise<Map<string, string>> {
  const plugin = fixturePlugin();
  const claudeDir = await fs.mkdtemp(path.join(root, 'claude-'));
  const devflowDir = path.join(claudeDir, 'devflow');
  await installViaFileCopy({
    switches: ALL_SWITCHES_ON,
    plugins: [plugin],
    claudeDir,
    devflowDir,
    skillsMap: new Map(),
    agentsMap: buildAssetMaps([plugin]).agentsMap,
    isPartialInstall: false,
    spinner,
    backups: await testBackups(claudeDir, { claudeDir, devflowDir }),
    ...(dirs === undefined ? {} : { agentSourceDirs: dirs }),
  });

  // The provider is any non-github one: what is under test is which TREE the
  // agent came out of, not which provider asked for it.
  const converged = await convergeTrackerArtifacts({
    claudeDir,
    provider: 'jira',
    warn: () => {},
    ...(dirs === undefined ? {} : { agentSourceDirs: dirs }),
  });
  expect(converged.agent, `the Tracker agent's own owner must have written it`).toBe('installed');

  const installed = new Map<string, string>();
  for (const name of ALL_AGENTS) {
    installed.set(
      name,
      await fs.readFile(path.join(claudeDir, 'agents', 'devflow', `${name}.md`), 'utf-8'),
    );
  }
  return installed;
}

/** Model recorded in a piece of agent content — the observable both consumers share. */
function modelOf(content: string): string {
  const result = readFrontmatterModel(content);
  if (!result.ok || !result.value) {
    throw new Error('agent content carries no frontmatter model — fixture is malformed');
  }
  return result.value;
}

/** Effort recorded in a piece of agent content; '' when the file ships none. */
function effortOf(content: string): string {
  const result = readFrontmatterEffort(content);
  if (!result.ok) {
    throw new Error('agent content carries no frontmatter — fixture is malformed');
  }
  return result.value;
}

describe('agentSourceDirs() owns the dist-first policy', () => {
  it('lists the compiled directory before the source directory', () => {
    expect(agentSourceDirs()).toEqual([compiledAgentsDir(), agentsDir()]);
  });

  it('resolves both directories against an injected root', () => {
    const root = path.join(os.tmpdir(), 'devflow-precedence-root');
    for (const dir of agentSourceDirs(root)) {
      expect(dir.startsWith(root), `${dir} must be rooted at the injected root`).toBe(true);
    }
  });

  it('names at least two directories, compiled first (non-vacuity)', () => {
    const dirs = agentSourceDirs();
    expect(dirs.length).toBeGreaterThan(1);
    expect(dirs[0]).toBe(compiledAgentsDir());
  });
});

describe('source order for the eight switch combinations', () => {
  const root = path.join(os.tmpdir(), 'devflow-precedence-orders');
  const tree = (name: string, kind: 'commands' | 'agents'): string => path.join(root, 'dist', name, kind);

  /**
   * Each combination with the off trees it consults, most-preferred first. The literals are
   * spelled here on purpose: the owner derives them from the build's constants, so a test that
   * reused those constants would pass whatever the owner did.
   */
  const COMBINATIONS: ReadonlyArray<{
    readonly label: string;
    readonly curation: boolean;
    readonly compliance: boolean;
    readonly tdd: boolean;
    readonly design: boolean;
    readonly offTrees: readonly string[];
  }> = [
    { label: 'all on', curation: true, compliance: true, tdd: true, design: true, offTrees: [] },
    { label: 'curation off, compliance on', curation: false, compliance: true, tdd: true, design: true, offTrees: ['curation-off'] },
    { label: 'curation on, compliance off', curation: true, compliance: false, tdd: true, design: true, offTrees: ['compliance-off'] },
    { label: 'curation and compliance off', curation: false, compliance: false, tdd: true, design: true, offTrees: ['curation-compliance-off', 'curation-off', 'compliance-off'] },
    { label: 'tdd off', curation: true, compliance: true, tdd: false, design: true, offTrees: ['tdd-off'] },
    { label: 'curation and tdd off', curation: false, compliance: true, tdd: false, design: true, offTrees: ['curation-tdd-off', 'curation-off', 'tdd-off'] },
    { label: 'compliance and tdd off', curation: true, compliance: false, tdd: false, design: true, offTrees: ['compliance-tdd-off', 'compliance-off', 'tdd-off'] },
    {
      label: 'curation, compliance and tdd off',
      curation: false,
      compliance: false,
      tdd: false,
      design: true,
      offTrees: ['curation-compliance-tdd-off', 'curation-compliance-off', 'curation-tdd-off', 'compliance-tdd-off', 'curation-off', 'compliance-off', 'tdd-off'],
    },
  ];

  const NORMAL_COMMANDS = [path.join(root, 'dist', 'commands')];
  const NORMAL_AGENTS = [path.join(root, 'dist', 'agents'), path.join(root, 'src', 'assets', 'agents')];

  for (const combination of COMBINATIONS) {
    const { label, curation, compliance, tdd, design, offTrees } = combination;

    it(`commandSourceDirs lists the off trees before the compiled directory, most-preferred first: ${label}`, () => {
      expect(commandSourceDirs({ curation, compliance, tdd, design }, root)).toEqual([
        ...offTrees.map(name => tree(name, 'commands')),
        ...NORMAL_COMMANDS,
      ]);
    });

    it(`agentSourceDirs lists the off trees before the compiled and source directories: ${label}`, () => {
      expect(agentSourceDirs(root, { curation, compliance, tdd, design })).toEqual([
        ...offTrees.map(name => tree(name, 'agents')),
        ...NORMAL_AGENTS,
      ]);
    });
  }

  it('the all-on order is the old single list, and the agent default is all on', () => {
    expect(commandSourceDirs(ALL_SWITCHES_ON, root)).toEqual(NORMAL_COMMANDS);
    expect(agentSourceDirs(root, ALL_SWITCHES_ON)).toEqual(NORMAL_AGENTS);
    expect(agentSourceDirs(root)).toEqual(NORMAL_AGENTS);
  });

  it('the tree with the most axes off is consulted before every tree with fewer (non-vacuity)', () => {
    const dirs = commandSourceDirs({ curation: false, compliance: false, tdd: true, design: true }, root);
    expect(dirs.indexOf(tree('curation-compliance-off', 'commands'))).toBe(0);
    expect(dirs.length).toBe(4);
    const all = commandSourceDirs({ curation: false, compliance: false, tdd: false, design: true }, root);
    expect(all.indexOf(tree('curation-compliance-tdd-off', 'commands'))).toBe(0);
    expect(all.length).toBe(8);
    const allFour = commandSourceDirs({ curation: false, compliance: false, tdd: false, design: false }, root);
    expect(allFour[0]).toBe(tree('curation-compliance-tdd-design-off', 'commands'));
    expect(allFour.length).toBe(16);
  });

  it('the eight orders differ from each other, so no switch is ignored (known-bad probe)', () => {
    const orders = COMBINATIONS.map(c => JSON.stringify(commandSourceDirs(c, root)));
    expect(new Set(orders).size).toBe(COMBINATIONS.length);
    const agentOrders = COMBINATIONS.map(c => JSON.stringify(agentSourceDirs(root, c)));
    expect(new Set(agentOrders).size).toBe(COMBINATIONS.length);
  });
});

describe('installer and loadShippedAgentDefaults agree on every registry agent', () => {
  let tmpRoot: string;
  let distDir: string;
  let srcDir: string;

  /**
   * Write one fixture tree: each named agent's real frontmatter with the model
   * replaced by a sentinel, so the tree an answer came from is observable in the
   * installed bytes and in the parsed default alike.
   */
  async function writeTree(dir: string, names: readonly string[], model: string): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
    for (const name of names) {
      const real = resolveAgentSource(name).content;
      const fm = splitFrontmatter(real);
      if (!fm) throw new Error(`agent '${name}' has no frontmatter — fixture cannot be derived`);
      const block = fm.block.replace(/^model:.*$/m, `model: ${model}`);
      await fs.writeFile(path.join(dir, `${name}.md`), `${block}\nbody\n`, 'utf-8');
    }
  }

  beforeAll(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-agent-precedence-'));
    distDir = path.join(tmpRoot, 'dist-agents');
    srcDir = path.join(tmpRoot, 'src-agents');
    await writeTree(distDir, COMPILED_AGENTS, DIST_MODEL);
    await writeTree(srcDir, ALL_AGENTS, SRC_MODEL);
  });

  afterAll(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('the fixture split is non-vacuous: some agents are compiled, some are not', () => {
    expect(COMPILED_AGENTS.length, 'no compiled agent — run `npm run build:mds`').toBeGreaterThan(0);
    expect(
      COMPILED_AGENTS.length,
      'every agent is compiled — the src-fallback arm would go unexercised',
    ).toBeLessThan(ALL_AGENTS.length);
  });

  it('both consumers pick the same tree for every agent, given the same list', async () => {
    const dirs: AgentSourceDirs = [distDir, srcDir];
    const installed = await installAll(tmpRoot, dirs);
    const defaults = await loadShippedAgentDefaults(dirs);

    for (const name of ALL_AGENTS) {
      const expected = COMPILED_AGENTS.includes(name) ? DIST_MODEL : SRC_MODEL;
      expect(
        modelOf(installed.get(name)!),
        `installer resolved agent '${name}' from the wrong tree`,
      ).toBe(expected);
      expect(
        defaults[name]?.model,
        `loadShippedAgentDefaults resolved agent '${name}' from the wrong tree`,
      ).toBe(expected);
      expect(
        defaults[name]?.model,
        `installer and loadShippedAgentDefaults disagree on agent '${name}'`,
      ).toBe(modelOf(installed.get(name)!));
    }
  });

  it('known-bad probe: a reversed list flips BOTH consumers, and is detected', async () => {
    // If the assertion above were order-blind it would also pass here.
    const reversed: AgentSourceDirs = [srcDir, distDir];
    const installed = await installAll(tmpRoot, reversed);
    const defaults = await loadShippedAgentDefaults(reversed);

    for (const name of ALL_AGENTS) {
      expect(modelOf(installed.get(name)!), `installer ignored the reversed order for '${name}'`).toBe(SRC_MODEL);
      expect(defaults[name]?.model, `loadShippedAgentDefaults ignored the reversed order for '${name}'`).toBe(SRC_MODEL);
    }

    // The reversal must actually change the answer for the compiled population,
    // or the canonical assertion above proves nothing about ordering.
    for (const name of COMPILED_AGENTS) {
      expect(modelOf(installed.get(name)!), `reversing the list left '${name}' unchanged`).not.toBe(DIST_MODEL);
    }
  });
});

describe('the real tree resolves identically in all three consumers', () => {
  let tmpRoot: string;

  beforeAll(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-agent-precedence-real-'));
  });

  afterAll(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('the installer installs byte-for-byte what resolveAgentSource resolves, bar the tracker-server stamp', async () => {
    const installed = await installAll(tmpRoot);
    for (const name of ALL_AGENTS) {
      const content = installed.get(name) as string;
      const source = resolveAgentSource(name).content;
      if (!isTrackerStampedAgent(name)) {
        expect(content, `installed '${name}' differs from the harness-resolved source`).toBe(source);
        continue;
      }
      // Git and Tracker wear the default tracker servers on their tools line and nothing else
      // differs: stripping the stamp gives the resolved source back, byte for byte.
      expect(content, `installed '${name}' carries no stamp`).not.toBe(source);
      expect(content).toContain(trackerServerTools(TRACKER_MCP_SERVERS_DEFAULT).map(t => `"${t}"`).join(', '));
      const stripped = stampAgentTools(content, []);
      expect(stripped.ok && stripped.value.content, `installed '${name}' differs from the source beyond the stamp`).toBe(source);
    }
  });

  it('both resolution arms are exercised on the real tree (non-vacuity)', () => {
    const origins = ALL_AGENTS.map(name => resolveAgentSource(name).origin);
    expect(origins, 'no agent resolves from the compiled tree').toContain('dist');
    expect(origins, 'no agent resolves from the source tree').toContain('src');
  });

  it('loadShippedAgentDefaults reports the model and effort of the file the resolver picked', async () => {
    const defaults = await loadShippedAgentDefaults();
    for (const name of ALL_AGENTS) {
      const source = resolveAgentSource(name).content;
      expect(
        defaults[name]?.model,
        `loadShippedAgentDefaults read agent '${name}' from a different file than the resolver`,
      ).toBe(modelOf(source));
      expect(
        defaults[name]?.effort ?? '',
        `loadShippedAgentDefaults read the effort of agent '${name}' from a different file than its model`,
      ).toBe(effortOf(source));
    }
  });
});
