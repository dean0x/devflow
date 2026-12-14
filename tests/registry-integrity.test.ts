/**
 * Registry integrity guards.
 *
 * Guard 1 (forward): every skill/agent/rule declared in DEVFLOW_PLUGINS exists on disk
 *   in src/assets/{skills,agents,rules}/.
 * Guard 2 (reverse/orphan): every file in src/assets/{skills,agents,rules}/ is claimed
 *   by at least one plugin in DEVFLOW_PLUGINS.
 *
 * Guard 4 (commands forward/reverse): every declared command has a source file in
 *   src/assets/commands/; every host source is declared in DEVFLOW_PLUGINS.
 *   Dist check skipped when dist/commands/ is absent.
 *
 * Guard 5 (build-gated, spawn accuracy): every subagent_type spawned in a compiled
 *   dist/commands/ file is declared in the owning plugin's agents array, AND every
 *   declared agent is actually spawned in at least one of the plugin's compiled commands
 *   (bidirectional; skips commands that use no subagent_type syntax).
 *   Fails LOUD when dist/commands/ is absent (was previously a silent skip).
 *
 * These guards replace the plugin.json manifest checks that were removed in the
 * src/ restructure. The DEVFLOW_PLUGINS registry in src/core/plugins.ts is now the
 * sole source of truth for asset membership.
 */

import { describe, it, expect } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import { DEVFLOW_PLUGINS, getAllSkillNames, getAllAgentNames, getAllRuleNames, getAllCommandNames } from '../src/core/plugins.js';
import { BUILT_IN_SPAWN_TYPES, collectOperationNames, compiledBuilds, compiledCommandTrees, resolveAgentSource } from './helpers.js';
import { GIT_OPERATIONS, TRACK_OPERATIONS } from '../src/core/mds-variants.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const ASSETS_DIR = path.join(ROOT, 'src', 'assets');

// ---------------------------------------------------------------------------
// Guard 1: Forward — registry → disk
// ---------------------------------------------------------------------------

describe('Guard 1 (forward): every declared asset exists on disk', () => {
  it('every skill in DEVFLOW_PLUGINS exists as src/assets/skills/{name}/SKILL.md', async () => {
    const allSkills = getAllSkillNames();

    for (const skill of allSkills) {
      const skillMd = path.join(ASSETS_DIR, 'skills', skill, 'SKILL.md');
      await expect(
        fs.access(skillMd),
        `Skill '${skill}' is declared in DEVFLOW_PLUGINS but src/assets/skills/${skill}/SKILL.md does not exist`,
      ).resolves.toBeUndefined();
    }
  });

  it('every agent in DEVFLOW_PLUGINS is resolvable (dist-preferred, src-fallback)', () => {
    // Routed through resolveAgentSource so Phase 1 needs zero test edits when
    // git.md becomes git.mds and is served from dist/agents/ instead (AC-0.7).
    const allAgents = getAllAgentNames();

    for (const agent of allAgents) {
      expect(
        () => resolveAgentSource(agent),
        `Agent '${agent}' is declared in DEVFLOW_PLUGINS but could not be resolved from dist/agents/ or src/assets/agents/`,
      ).not.toThrow();
    }
  });

  it('every rule in DEVFLOW_PLUGINS exists as src/assets/rules/{name}.md', async () => {
    const allRules = getAllRuleNames();

    for (const rule of allRules) {
      const ruleFile = path.join(ASSETS_DIR, 'rules', `${rule}.md`);
      await expect(
        fs.access(ruleFile),
        `Rule '${rule}' is declared in DEVFLOW_PLUGINS but src/assets/rules/${rule}.md does not exist`,
      ).resolves.toBeUndefined();
    }
  });
});

// ---------------------------------------------------------------------------
// Guard 2: Reverse/orphan — disk → registry
// ---------------------------------------------------------------------------

describe('Guard 2 (reverse/orphan): every on-disk asset is claimed by a plugin', () => {
  it('every dir in src/assets/skills/ is declared in DEVFLOW_PLUGINS', async () => {
    // Union FEATURE_OWNED skills — compliance asset stays in src/assets/skills/ but is
    // managed by the feature system, not any plugin (step 1.5 de-registration).
    // Independent literal per EXCLUDED-as-oracle trap.
    const referencedSkills = new Set([...getAllSkillNames(), 'compliance']);
    const skillDirs = await fs.readdir(path.join(ASSETS_DIR, 'skills'));

    const orphans = skillDirs.filter(dir => !referencedSkills.has(dir));

    expect(
      orphans,
      `Orphaned skill dirs in src/assets/skills/ are not declared in DEVFLOW_PLUGINS:\n  ${orphans.join('\n  ')}\nAdd them to a plugin in src/core/plugins.ts.`,
    ).toHaveLength(0);
  });

  /**
   * Named collector: agent names declared by the files in src/assets/agents/.
   *
   * Two extensions declare an agent. `<name>.md` is hand-authored and installs as-is;
   * `<name>.mds` is an MDS generator host whose compiled artifact is dist/agents/<name>.md.
   * Both are sources, so both must be claimed by a plugin.
   *
   * Used by the orphan assertion AND by the known-bad probe below, so the probe
   * exercises the real collector rather than a shadow re-implementation.
   */
  function collectAgentSourceNames(entries: readonly string[]): string[] {
    return entries
      .filter(f => f.endsWith('.md') || f.endsWith('.mds'))
      .map(f => f.replace(/\.mds?$/, ''));
  }

  it('every file in src/assets/agents/ is declared in DEVFLOW_PLUGINS', async () => {
    const referencedAgents = new Set(getAllAgentNames());
    const agentFiles = await fs.readdir(path.join(ASSETS_DIR, 'agents'));
    const declared = collectAgentSourceNames(agentFiles);

    // Non-vacuity: the collector must see every registered agent. An `.md`-only
    // filter leaves 15 of 16 in place while `git` (an .mds generator host) silently
    // disappears — an orphan check that passes because it looked at nothing (GAP-07).
    expect(
      declared.sort(),
      'src/assets/agents/ must account for every registered agent — a filter that drops ' +
      'generator hosts makes this orphan check vacuous for them (GAP-07)',
    ).toEqual(expect.arrayContaining([...getAllAgentNames()].sort()));

    const orphans = declared.filter(name => !referencedAgents.has(name));

    expect(
      orphans,
      `Orphaned agent files in src/assets/agents/ are not declared in DEVFLOW_PLUGINS:\n  ${orphans.join('\n  ')}\nAdd them to a plugin in src/core/plugins.ts.`,
    ).toHaveLength(0);
  });

  it('known-bad probe: an .md-only filter drops generator hosts from the orphan corpus (GAP-07)', () => {
    // Mechanic 2 (H10): a synthetic directory listing, no committed file touched.
    // The pre-repoint filter — `.filter(f => f.endsWith('.md'))` — is applied to the
    // same listing; it must lose the generator host that the real collector keeps.
    const listing = ['code.md', 'review.md', 'git.mds'];
    const mdOnly = listing.filter(f => f.endsWith('.md')).map(f => path.basename(f, '.md'));

    expect(collectAgentSourceNames(listing)).toContain('git');
    expect(mdOnly, 'the .md-only filter must be the weaker of the two (this is the defect)').not.toContain('git');
  });

  it('every file in src/assets/rules/ is declared in DEVFLOW_PLUGINS', async () => {
    // Union FEATURE_OWNED rules — the compliance and behavior rules stay in src/assets/rules/
    // but are managed by the feature system, not any plugin (step 1.5 de-registration).
    // Independent literals per EXCLUDED-as-oracle trap.
    const referencedRules = new Set([...getAllRuleNames(), 'compliance', 'behavior']);
    const ruleFiles = await fs.readdir(path.join(ASSETS_DIR, 'rules'));

    const orphans = ruleFiles
      .filter(f => f.endsWith('.md'))
      .map(f => path.basename(f, '.md'))
      .filter(name => !referencedRules.has(name));

    expect(
      orphans,
      `Orphaned rule files in src/assets/rules/ are not declared in DEVFLOW_PLUGINS:\n  ${orphans.join('\n  ')}\nAdd them to a plugin in src/core/plugins.ts.`,
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Guard 3: Intra-plugin duplicates and rule ownership
// ---------------------------------------------------------------------------
//
// Skills and agents are intentionally shared across plugins — e.g. `git` is
// used by plan, implement, resolve, and others; `apply-feature-knowledge` is
// used by several plugins. getAllSkillNames() / getAllAgentNames() deduplicate
// via Set internally. Guard 3 therefore checks two things:
//
//   (a) No plugin declares the same asset twice within its own list (accidental
//       in-plugin duplicate that would be a copy-paste error).
//   (b) Rules are plugin-scoped and MUST be unique across plugins — each rule
//       is owned and installed by exactly one plugin.

describe('Guard 3 (intra-plugin duplicates + rule ownership)', () => {
  it('no plugin declares the same skill twice in its own list', () => {
    for (const plugin of DEVFLOW_PLUGINS) {
      const seen = new Set<string>();
      for (const skill of plugin.skills) {
        expect(
          seen.has(skill),
          `Plugin '${plugin.name}' declares skill '${skill}' more than once in its skills list.`,
        ).toBe(false);
        seen.add(skill);
      }
    }
  });

  it('no plugin declares the same agent twice in its own list', () => {
    for (const plugin of DEVFLOW_PLUGINS) {
      const seen = new Set<string>();
      for (const agent of plugin.agents) {
        expect(
          seen.has(agent),
          `Plugin '${plugin.name}' declares agent '${agent}' more than once in its agents list.`,
        ).toBe(false);
        seen.add(agent);
      }
    }
  });

  it('each rule is declared by exactly one plugin (rules are plugin-scoped)', () => {
    const seen = new Map<string, string>(); // rule → first plugin

    for (const plugin of DEVFLOW_PLUGINS) {
      for (const rule of plugin.rules) {
        if (seen.has(rule)) {
          expect.unreachable(
            `Rule '${rule}' is declared by both '${seen.get(rule)}' and '${plugin.name}'. ` +
            `Rules are plugin-scoped and must belong to exactly one plugin.`,
          );
        }
        seen.set(rule, plugin.name);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Guard 4: Command source integrity — declared ↔ src/assets/commands/ sources
// ---------------------------------------------------------------------------

describe('Guard 4 (command integrity): declared commands ↔ source files', () => {
  const commandsSrcDir = path.join(ROOT, 'src', 'assets', 'commands');
  const distCommandsDir = path.join(ROOT, 'dist', 'commands');

  it('every declared command has a source file in src/assets/commands/', async () => {
    const declaredCommands = getAllCommandNames();

    for (const name of declaredCommands) {
      const mdsPath = path.join(commandsSrcDir, `${name}.mds`);
      const mdPath = path.join(commandsSrcDir, `${name}.md`);
      const mdsExists = await fs.access(mdsPath).then(() => true).catch(() => false);
      const mdExists = await fs.access(mdPath).then(() => true).catch(() => false);
      expect(
        mdsExists || mdExists,
        `Command '${name}' declared in DEVFLOW_PLUGINS has no source file in src/assets/commands/ (.mds or .md)`,
      ).toBe(true);
    }
  });

  it('every host source in src/assets/commands/ is declared in DEVFLOW_PLUGINS', async () => {
    const allFiles = await fs.readdir(commandsSrcDir);
    // Host sources: non-partial (.mds or .md) files — partials start with _ or live in _partials/
    const hostSources = allFiles
      .filter(f => !f.startsWith('_') && (f.endsWith('.mds') || f.endsWith('.md')))
      .map(f => f.replace(/\.(mds|md)$/, ''));

    const declaredSet = new Set(getAllCommandNames());
    const orphans = hostSources.filter(name => !declaredSet.has(name));

    expect(
      orphans,
      `Orphaned command source files in src/assets/commands/ not declared in DEVFLOW_PLUGINS:\n  ${orphans.join('\n  ')}\nAdd them to a plugin commands[] in src/core/plugins.ts.`,
    ).toHaveLength(0);
  });

  it('compiled dist/commands/ matches declared commands (fails when dist absent — run `npm run build`)', async () => {
    const distExists = await fs.access(distCommandsDir).then(() => true).catch(() => false);
    // M4: dist must be built before this test suite runs — a missing dist is a test failure, not a skip.
    expect(distExists, 'dist/commands/ must exist — run `npm run build` before running the test suite').toBe(true);

    const distFiles = await fs.readdir(distCommandsDir);
    const compiledNames = distFiles.filter(f => f.endsWith('.md')).map(f => f.replace(/\.md$/, ''));
    const declaredSet = new Set(getAllCommandNames());

    const orphanDist = compiledNames.filter(name => !declaredSet.has(name));
    expect(
      orphanDist,
      `Compiled dist/commands/ files not declared in DEVFLOW_PLUGINS:\n  ${orphanDist.join('\n  ')}`,
    ).toHaveLength(0);

    const missingCompiled = [...declaredSet].filter(name => !compiledNames.includes(name));
    expect(
      missingCompiled,
      `Declared commands missing from dist/commands/ (run npm run build:mds):\n  ${missingCompiled.join('\n  ')}`,
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Guard 5: Build-gated spawn accuracy — subagent_type ↔ plugin agents arrays
// ---------------------------------------------------------------------------
//
// For each plugin that has compiled commands (dist/commands/{name}.md):
//   Forward:  every subagent_type="X" spawned in a compiled command is declared in
//             the owning plugin's agents array.
//   Reverse:  every agent declared in the plugin's agents array is spawned (with
//             subagent_type syntax) in at least one of the plugin's compiled commands.
//
// Commands that contain NO spawn pattern at all (neither subagent_type nor agentType) are skipped
// from both checks. No command uses agentType now; the harvest guards the option form of a spawn
// if a command uses it again.
//
// Explore and Plan are registered agents like any other: devflow ships agents named Explore and Plan
// that override the Claude Code built-ins, so each is declared and checked in both directions.
// BUILT_IN_SPAWN_TYPES, the closed set of built-in types without an agent file that the forward arm
// admits by exact name (spawnedRegistryNames), is empty.
// Fails LOUD when dist/commands/ is absent — a silent skip is not a guard.

// Matches both Agent(subagent_type="Name") and subagent_type: "Name" syntax.
const SPAWN_RE = /subagent_type[=:]\s*"([^"]+)"/gi;

// Also matches agentType: "Name" (the option form of a fenced spawn).
// Harvesting this signal lets Guard 5 verify the agents such spawns name without a blanket exemption.
const AGENT_TYPE_RE = /agentType:\s*"([^"]+)"/gi;

/**
 * Normalize an agent name for comparison across naming conventions:
 *   - Registry uses filenames:   debug, code
 *   - subagent_type uses frontmatter name field: Debug, Code
 * Strip hyphens and lowercase so both representations collapse to the same key.
 */
const normalize = (name: string) => name.replace(/-/g, '').toLowerCase();

/**
 * Named collector (pure): the normalized agent names a compiled command spawns, by `subagent_type` or
 * `agentType`. A `subagent_type` that byte-equals an entry of BUILT_IN_SPAWN_TYPES is skipped BEFORE
 * `normalize`: a built-in without an agent file is declared by no plugin. The compare is on the raw text, so
 * a type outside the set, `general-purpose` included, reaches `normalize` and is reported as undeclared. The
 * `agentType` harvest has no such exemption: it names roster agents only.
 */
export function spawnedRegistryNames(content: string): Set<string> {
  const spawned = new Set<string>();
  for (const m of content.matchAll(SPAWN_RE)) {
    if (BUILT_IN_SPAWN_TYPES.includes(m[1])) continue;
    spawned.add(normalize(m[1]));
  }
  for (const m of content.matchAll(AGENT_TYPE_RE)) {
    spawned.add(normalize(m[1]));
  }
  return spawned;
}

describe('Guard 5 (build-gated): spawned agents ↔ plugin agent declarations', () => {
  const distCommandsDir = path.join(ROOT, 'dist', 'commands');

  it('spawned subagent_types are declared, and declared agents are spawned (fail-loud when dist absent)', async () => {
    const distExists = await fs.access(distCommandsDir).then(() => true).catch(() => false);
    // FAIL-LOUD: a guard that silently skips on a missing build artifact is not a guard.
    expect(
      distExists,
      'dist/commands/ is absent — run `npm run build` first (Guard 5 cannot verify without compiled files)',
    ).toBe(true);

    // Build: command name → owning plugin
    const commandOwner = new Map<string, typeof DEVFLOW_PLUGINS[number]>();
    for (const plugin of DEVFLOW_PLUGINS) {
      for (const cmd of plugin.commands) {
        const name = cmd.replace(/^\//, '');
        commandOwner.set(name, plugin);
      }
    }

    const violations: string[] = [];

    // Aggregates spawned agents per plugin across ALL its commands.
    // Used by the reverse check so a declared agent only needs to appear
    // in at least one of the plugin's commands — not every command.
    const pluginAggregateSpawned = new Map<string, Set<string>>();

    for (const [cmdName, plugin] of commandOwner) {
      const filePath = path.join(distCommandsDir, `${cmdName}.md`);
      let content: string;
      try {
        content = await fs.readFile(filePath, 'utf-8');
      } catch {
        continue; // dist file absent — Guard 4 dist-check catches this
      }

      // Collect all spawned agent names (normalized, deduplicated).
      // Harvest both subagent_type= / subagent_type: AND agentType:, so a command that spawns by
      // the option form, if one does again, is checked without a blanket exemption.
      const spawned = spawnedRegistryNames(content);

      // If the command uses no known spawn syntax at all, skip both checks.
      if (spawned.size === 0) continue;

      const declaredAgents = new Set(plugin.agents.map(normalize));

      // Forward: spawned → declared (per-command)
      for (const agentNorm of spawned) {
        if (!declaredAgents.has(agentNorm)) {
          violations.push(
            `${cmdName}.md spawns '${agentNorm}' but '${plugin.name}'.agents does not declare it`,
          );
        }
      }

      // Accumulate per-plugin for the post-loop reverse check.
      const aggregate = pluginAggregateSpawned.get(plugin.name) ?? new Set<string>();
      for (const agentNorm of spawned) aggregate.add(agentNorm);
      pluginAggregateSpawned.set(plugin.name, aggregate);
    }

    // Reverse: declared → spawned (per-plugin aggregate).
    // Checks that each declared agent is spawned in AT LEAST ONE of the plugin's
    // compiled commands — not necessarily every command.
    // Both subagent_type and agentType are harvested, so an agent spawned by the option form,
    // if a command uses it again, counts as spawned without a blanket plugin exemption.
    for (const plugin of DEVFLOW_PLUGINS) {
      const aggregate = pluginAggregateSpawned.get(plugin.name);
      if (aggregate === undefined) continue; // no known spawn syntax in any command — skip

      const declaredAgents = new Set(plugin.agents.map(normalize));
      for (const agentNorm of declaredAgents) {
        if (!aggregate.has(agentNorm)) {
          violations.push(
            `'${plugin.name}'.agents declares '${agentNorm}' but none of its compiled commands spawn it via subagent_type`,
          );
        }
      }
    }

    expect(
      violations,
      `Agent spawn mismatches (fix agents[] in src/core/plugins.ts):\n  ${violations.join('\n  ')}`,
    ).toHaveLength(0);
  });

  it('declares the Git and Track charter routes in ambient and retains Setup in core skills', () => {
    const ambient = DEVFLOW_PLUGINS.find(plugin => plugin.name === 'devflow-ambient');
    const missingRoutes = (agents: readonly string[]): string[] =>
      ['git', 'track'].filter(agent => !agents.includes(agent));
    expect(missingRoutes(ambient?.agents ?? [])).toEqual([]);
    expect(missingRoutes(ambient?.agents.filter(agent => agent !== 'track') ?? [])).toEqual(['track']);
    expect(DEVFLOW_PLUGINS.find(plugin => plugin.name === 'devflow-core-skills')?.agents).toContain('setup');
  });

  it('known-bad probes: every spawn type is harvested, Plan and general-purpose included, because no built-in is exempt', () => {
    // devflow ships an agent for Explore and for Plan, so the closed set of exempt built-ins is empty.
    expect(BUILT_IN_SPAWN_TYPES).toEqual([]);
    const harvest = (text: string): string[] => [...spawnedRegistryNames(text)];

    // Controls: a roster spawn is harvested, in both spawn syntaxes.
    expect(harvest('Agent(subagent_type="Explore"):')).toEqual(['explore']);
    expect(harvest('agent(`go`, { agentType: "Fix" })')).toEqual(['fix']);

    // Plan is harvested like any roster agent, in the fenced and the one-line prose spawn, so Guard 5
    // requires a plugin to declare it.
    expect(harvest('Agent(subagent_type="Plan"):')).toEqual(['plan']);
    expect(harvest('Spawn 3 `Agent(subagent_type="Plan")` agents')).toEqual(['plan']);
    expect(harvest('agent(`go`, { agentType: "Plan" })')).toEqual(['plan']);

    // A type with no agent file is harvested too, so Guard 5 reports it as an undeclared name.
    expect(harvest('Agent(subagent_type="general-purpose"):')).toEqual(['generalpurpose']);
  });
});

// Guard 6: each call must route in the build it uses. Every route must have a
// caller somewhere across the on and off trees, or a named internal caller.
const ROUTED_OPS = { Git: GIT_OPERATIONS, Track: TRACK_OPERATIONS } as const;
type RoutedAgent = keyof typeof ROUTED_OPS;
type RouteMap = ReadonlyMap<RoutedAgent, ReadonlySet<string>>;
const ROUTED_AGENTS = ['Git', 'Track'] as const satisfies readonly RoutedAgent[];
const isRoutedAgent = (agent: string | undefined): agent is RoutedAgent => agent === 'Git' || agent === 'Track';
const ROUTED_OP_MENTION = new RegExp(String.raw`(?<![\w-])(?:${Object.values(ROUTED_OPS).flat().join('|')})(?![\w-])`, 'g');
const ROUTED_OP_SET = new Set<string>(Object.values(ROUTED_OPS).flat());
const OPERATION_VALUE = /\bOPERATION:[ \t]+([a-z][a-z0-9-]*)\b/g;

const INLINE_OPERATIONS = [
  { file: 'resolve.md', pattern: /Run the script inline — it is the whole `update-pr-evidence` operation, with no Git agent spawn(?: —|:)/, op: 'update-pr-evidence', reason: 'Bash refreshes evidence inline.' },
  { file: 'resolve.md', pattern: /Run the script inline — it is the whole `check-merge-readiness` operation, with no Git agent spawn(?: —|:)/, op: 'check-merge-readiness', reason: 'Bash checks merge readiness inline.' },
] as const;

interface OperationCall {
  readonly agent: RoutedAgent | undefined;
  readonly op: string;
  readonly location: string;
  readonly inline?: true;
}

function collectOperationCalls(file: string, text: string): OperationCall[] {
  const calls: OperationCall[] = [];
  let fenced = false;
  let header: string | undefined;
  for (const [index, line] of text.split('\n').entries()) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      header = undefined;
      continue;
    }
    const location = `${file}:${index + 1}`;
    if (fenced) {
      header = /^\s*Agent\(subagent_type="([^"]+)"/.exec(line)?.[1] ?? /\bagentType:\s*"([^"]+)"/.exec(line)?.[1] ?? header;
      const op = /^[ \t]*"?OPERATION:[ \t]+([a-z][a-z0-9-]*)\b/.exec(line)?.[1];
      if (op !== undefined && (isRoutedAgent(header) || ROUTED_OP_SET.has(op))) {
        calls.push({ agent: isRoutedAgent(header) ? header : undefined, op, location });
      }
      continue;
    }
    const agent = /\bsubagent_type\s*=\s*"([^"]+)"/.exec(line)?.[1];
    const explicit = [...line.matchAll(OPERATION_VALUE)].map(match => match[1]);
    const inline = INLINE_OPERATIONS.find(row => path.basename(file) === row.file && row.pattern.test(line));
    if (inline !== undefined && agent === undefined && explicit.length === 0) {
      calls.push({ agent: 'Git', op: inline.op, location, inline: true });
      continue;
    }
    // A reference to a previous spawn, or a prohibition on a second spawn, is not a call.
    const positiveSpawn = /\bspawns?\s+(?:`|[A-Za-z])/i.test(line) && !/\bspawn\s+(?:returned|nothing)\b/i.test(line) && !/\b(?:never|do not) spawn\b/i.test(line);
    const mentioned = positiveSpawn ? [...line.matchAll(ROUTED_OP_MENTION)].map(match => match[0]) : [];
    for (const op of new Set([...explicit, ...mentioned])) {
      if (isRoutedAgent(agent) || ROUTED_OP_SET.has(op)) {
        calls.push({ agent: isRoutedAgent(agent) ? agent : undefined, op, location });
      }
    }
  }
  return calls;
}

function invalidCalls(routes: RouteMap, calls: readonly OperationCall[]): string[] {
  return calls.flatMap(({ agent, op, location, inline }) => {
    if (inline) return [];
    if (agent === undefined) return [`${location}: OPERATION: ${op} has no Git or Track agent type`];
    return routes.get(agent)?.has(op) ? [] : [`${location}: ${agent} does not route ${op}`];
  });
}

const INTERNAL_GIT_OPS = new Set([
  'learn-conventions', // setup-task loads it if conventions are absent.
  'check-ci-status', // check-merge-readiness loads it for its PR.
]);

function uncalledRoutes(routes: RouteMap, calls: readonly OperationCall[]): string[] {
  const called = new Set(calls.map(({ agent, op }) => `${agent}/${op}`));
  return [...routes].flatMap(([agent, ops]) => [...ops]
    .filter(op => !called.has(`${agent}/${op}`) && !(agent === 'Git' && INTERNAL_GIT_OPS.has(op)))
    .map(op => `${agent} routes ${op} but no compiled command calls it`));
}

function builtRoutes(complianceOff: boolean): RouteMap {
  return new Map(ROUTED_AGENTS.map(agent => {
    const key = complianceOff ? 'compliance-off' : 'on';
    const build = compiledBuilds('agents', agent.toLowerCase()).find(candidate => candidate.key === key);
    expect(build, `${agent} must have a ${key} build`).toBeDefined();
    const ops = collectOperationNames(build?.text ?? '');
    expect(ops.length, `${agent} must route operations in its ${key} build`).toBeGreaterThan(0);
    return [agent, new Set(ops)];
  }));
}

describe('Guard 6: Git and Track operation calls match their routing tables', () => {
  it('checks calls per build and reverse reach across every command tree', async () => {
    const on = builtRoutes(false);
    const off = builtRoutes(true);
    const allCalls: OperationCall[] = [];
    const violations: string[] = [];
    for (const tree of compiledCommandTrees(ROOT)) {
      const files = (await fs.readdir(path.join(ROOT, tree))).filter(file => file.endsWith('.md'));
      expect(files.length, tree).toBeGreaterThan(0);
      const calls = (await Promise.all(files.map(async file => {
        const rel = `${tree}/${file}`;
        return collectOperationCalls(rel, await fs.readFile(path.join(ROOT, rel), 'utf-8'));
      }))).flat();
      violations.push(...invalidCalls(tree.includes('compliance') ? off : on, calls));
      allCalls.push(...calls);
    }
    expect(new Set(allCalls.flatMap(call => call.agent === undefined || call.inline ? [] : [call.agent])).size).toBeGreaterThanOrEqual(2);
    expect(violations).toEqual([]);
    expect(uncalledRoutes(on, allCalls)).toEqual([]);
    expect(uncalledRoutes(off, allCalls)).toEqual([]);
  });

  const routes: RouteMap = new Map([
    ['Git', new Set(['gather-commit-list'])], ['Track', new Set(['fetch-issue'])],
  ]);

  it('uses the nearest header in a fence and rejects a Track op sent to Git', () => {
    const calls = collectOperationCalls('probe.md', [
      '```text', 'Agent(subagent_type="Git"):', '"OPERATION: fetch-issue',
      'Agent(subagent_type="Track"):', '"OPERATION: fetch-issue', '```',
    ].join('\n'));
    expect(calls.map(call => call.agent)).toEqual(['Git', 'Track']);
    expect(invalidCalls(routes, calls)).toEqual(['probe.md:3: Git does not route fetch-issue']);
  });

  it('checks prose, including a lead-in with an op but no explicit agent type', () => {
    const calls = collectOperationCalls('probe.md', [
      'Spawn `Agent(subagent_type="Track")` with `OPERATION: fetch-issue`.',
      'Spawn `Agent(subagent_type="Git")` with `fetch-issue`.',
      'Spawn the Track agent with `OPERATION: fetch-issue`:',
      'Never spawn `fetch-issue` again.',
      'If the spawn returned an issue, use its fetch-issue result.',
    ].join('\n'));
    expect(calls.map(call => call.agent)).toEqual(['Track', 'Git', undefined]);
    expect(invalidCalls(routes, calls)).toEqual([
      'probe.md:2: Git does not route fetch-issue',
      'probe.md:3: OPERATION: fetch-issue has no Git or Track agent type',
    ]);
  });

  it('requires the correct agent for whole operation names, even beside inline work', () => {
    const calls = collectOperationCalls('resolve.md', [
      'Use `Agent(subagent_type="Code")` with `OPERATION: fetch-issue`.',
      'The command spawns the Git agent for `fetch-issue`.',
      'Run the script inline — it is the whole `update-pr-evidence` operation, with no Git agent spawn: `OPERATION: fetch-issue`.',
      'Spawn the Code agent with `prefetch-issue` or `fetch-issue_extra`.',
    ].join('\n'));
    expect(invalidCalls(routes, calls)).toEqual([1, 2, 3].map(line =>
      `resolve.md:${line}: OPERATION: fetch-issue has no Git or Track agent type`));
  });

  it('counts an off-only call but rejects an uncalled Track route', () => {
    const calls = collectOperationCalls('dist/compliance-off/commands/release.md',
      'Spawn `Agent(subagent_type="Git")` with `OPERATION: gather-commit-list`.');
    expect(uncalledRoutes(routes, calls)).toEqual(['Track routes fetch-issue but no compiled command calls it']);
  });
});
