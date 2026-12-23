/**
 * Guard: the per-plugin skill closure (`requires:`) is bidirectionally complete.
 *
 * Skills are plugin-scoped (rules already were; agents and commands always have
 * been). A plugin therefore installs `skills ∪ requires`, and every `devflow:`
 * skill reference reachable from what that plugin installs has to land inside
 * that set — otherwise a selected plugin ships a prompt pointing at a skill the
 * install does not carry.
 *
 * The corpus is WIDENED past commands and agents to the skill bodies themselves
 * (design review C1): `review-methodology/SKILL.md` names ten pattern skills,
 * `git/SKILL.md` names `worktree-support`, `test-driven-development/SKILL.md`
 * names `testing`. An installed skill's own references are install-visible, so
 * the closure is iterated to a fixed point over
 *   dist/commands/*.md  ∪  agent sources  ∪  SKILL.md + references/** of every
 *   skill already in the closure
 * bounded by the number of registry skills (a skill is scanned at most once).
 *
 * Both directions are load-bearing:
 *   - forward  — a reference with no in-scope skill is a dangling prompt;
 *   - reverse  — a `requires` entry nothing references is a skill the user
 *     installs for no reason, and the table stops being derivable from evidence.
 *
 * Cloned from registry-integrity.test.ts Guard 1 (forward) / Guard 2 (reverse),
 * including its named-collector + synthetic-probe shape: every assertion runs
 * through the same collector the known-bad probe exercises, so a collector that
 * silently sees nothing cannot make the guard pass.
 */

import { describe, it, expect } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import { agentSourceDirs, commandSourceDirs } from '../../src/core/assets.js';
import { ALL_SWITCHES_ON, type VariantSwitches } from '../../src/core/curation-variants.js';
import {
  DEVFLOW_PLUGINS,
  FEATURE_OWNED_SKILLS,
  CURATION_GATED_SKILLS,
  TDD_GATED_SKILLS,
  SKILL_NAMESPACE,
  PRESENCE_GATED_SKILLS,
  TEMPLATE_SKILL_REFS,
  getAllSkillNames,
  skillsOf,
  type PluginDefinition,
} from '../../src/core/plugins.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SKILLS_DIR = path.join(ROOT, 'src', 'assets', 'skills');
const COMMANDS_DIR = path.join(ROOT, 'dist', 'commands');
const AGENT_DIRS = [path.join(ROOT, 'dist', 'agents'), path.join(ROOT, 'src', 'assets', 'agents')];

/**
 * Every distinct reference the corpus must clear, over the widened corpus.
 * Non-vacuity: a scanner that stopped matching would drop to zero and this
 * floor is what notices. Measured 2026-09-19 over 200 files / 297 sites at 44.
 * LOWERED 44 -> 41 by #449 (a deliberate exception to "a floor may only rise"):
 * the Code variants (D-CODE-VARIANTS) took the Step 0 table and the DOMAIN input
 * out of the Code prompt (D-NO-RUNTIME-SKILLS), and the three skill names
 * boundary-validation, dependency-research and patterns appeared only in that
 * deleted Step 0 and DOMAIN text, so they left the corpus with it. Old value 44;
 * accepted by the user 2026-10-12.
 * RAISED 41 -> 42 by #756: the Plan agent's ladder names dependency-research
 * again, in the line that sends a new package through it before install.
 */
const REF_TOKEN_FLOOR = 42;

/**
 * The namespace prefix, composed rather than spelled inline in the probes below.
 *
 * The probes deliberately feed the scanner names that are NOT skills — a typo, an
 * undeclared reference — and that is the whole point of them. Writing those as
 * source literals would also hand them to `tests/skill-references.test.ts`, whose
 * job is to catch exactly such a name appearing anywhere under `tests/`. The
 * probe input is byte-identical either way; only the spelling in this file moves,
 * so the global scanner stays strict instead of gaining an exemption for the one
 * file whose subject is invalid references.
 */
const NS = `${SKILL_NAMESPACE}`;

// ---------------------------------------------------------------------------
// Named collectors
// ---------------------------------------------------------------------------

/** One `devflow:` occurrence, with the bytes immediately to its left. */
interface RawRef {
  /** Full reference as written, e.g. `devflow:security` or `devflow:{focus}`. */
  readonly raw: string;
  /** The part after the colon. */
  readonly token: string;
  /** Repo-relative file it was found in. */
  readonly file: string;
}

/**
 * Named collector: every `devflow:`-prefixed SKILL reference in one file body.
 *
 * Two `devflow:` spellings in this repo are not skill references and are
 * classified out by their left context rather than by an allowlist of names —
 * an allowlist would also swallow a misspelt skill, which is precisely the
 * defect the forward arm exists to catch:
 *   - `/devflow:plan`              — a slash-command reference (leading `/`);
 *   - `<!-- devflow:review-summary` — a devflow marker comment.
 * Everything else is a skill reference and must resolve.
 */
export function collectSkillRefs(body: string, file: string): RawRef[] {
  const refs: RawRef[] = [];
  for (const match of body.matchAll(/(.{0,5})devflow:([A-Za-z0-9_{}-]+)/g)) {
    const left = match[1];
    if (left.endsWith('/')) continue;      // slash-command reference
    if (left.includes('<!--')) continue;   // devflow marker comment
    refs.push({ raw: `devflow:${match[2]}`, token: match[2], file });
  }
  return refs;
}

/**
 * Resolve one reference against a scope.
 *
 * A reference carrying a `{...}` placeholder is a TEMPLATE. It resolves through
 * the literal prefix in front of the placeholder: the Research agent's
 * `research-{RESEARCH_TYPE}` form resolves iff at least one in-scope skill
 * starts with `research-`. A template with NO literal prefix —
 * `devflow:{focus}` — has nothing to resolve against, and that is exactly the
 * one classified exception the registry declares.
 */
function resolveRef(ref: RawRef, scope: ReadonlySet<string>): 'in-scope' | 'template-exception' | 'out-of-scope' {
  if (TEMPLATE_SKILL_REFS.some(t => t.literal === ref.raw)) return 'template-exception';
  const brace = ref.token.indexOf('{');
  if (brace >= 0) {
    const prefix = ref.token.slice(0, brace);
    if (prefix.length === 0) return 'out-of-scope';
    return [...scope].some(s => s.startsWith(prefix)) ? 'in-scope' : 'out-of-scope';
  }
  // Presence-gated and feature-owned skills are referenced opportunistically:
  // /code-review spawns a language focus only when the installer stamped it
  // (D-LANGUAGE-FOCUS-STAMP), and the Review and Code agents proceed without a
  // skill whose invocation fails.
  if ((PRESENCE_GATED_SKILLS as readonly string[]).includes(ref.token)) return 'in-scope';
  if ((FEATURE_OWNED_SKILLS as readonly string[]).includes(ref.token)) return 'in-scope';
  return scope.has(ref.token) ? 'in-scope' : 'out-of-scope';
}

async function walkMarkdown(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walkMarkdown(full));
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

async function firstExistingAgentSource(name: string): Promise<string | undefined> {
  for (const dir of AGENT_DIRS) {
    const candidate = path.join(dir, `${name}.md`);
    try {
      await fs.access(candidate);
      return candidate;
    } catch { /* try the next directory in preference order */ }
  }
  return undefined;
}

async function readRefs(files: readonly string[], bodies?: ReadonlyMap<string, string>): Promise<RawRef[]> {
  const refs: RawRef[] = [];
  for (const file of files) {
    let body: string;
    try { body = bodies?.get(file) ?? await fs.readFile(file, 'utf-8'); } catch { continue; }
    refs.push(...collectSkillRefs(body, path.relative(ROOT, file)));
  }
  return refs;
}

/**
 * Named collector: the fixed-point reference closure of one plugin's installed
 * corpus. Returns every reference seen, so both arms read the same evidence.
 *
 * Bounded: each skill body is scanned at most once, so the loop runs at most
 * `getAllSkillNames().length + 1` times.
 */
async function collectPluginRefs(plugin: PluginDefinition, bodies?: ReadonlyMap<string, string>): Promise<RawRef[]> {
  const scope = skillsOf([plugin]);
  const seen: RawRef[] = [];
  const scanned = new Set<string>();

  let frontier: string[] = [];
  for (const command of plugin.commands) {
    frontier.push(path.join(COMMANDS_DIR, `${command.replace(/^\//, '')}.md`));
  }
  for (const agent of plugin.agents) {
    const source = await firstExistingAgentSource(agent);
    if (source !== undefined) frontier.push(source);
  }

  const bound = getAllSkillNames().length + 2;
  for (let round = 0; round < bound && frontier.length > 0; round++) {
    seen.push(...await readRefs(frontier, bodies));
    const next: string[] = [];
    for (const skill of scope) {
      if (scanned.has(skill)) continue;
      scanned.add(skill);
      next.push(...await walkMarkdown(path.join(SKILLS_DIR, skill)));
    }
    frontier = next;
  }
  return seen;
}

// ---------------------------------------------------------------------------
// Forward: every reference resolves inside skills ∪ requires
// ---------------------------------------------------------------------------

describe('requires closure (forward): every skill reference resolves in scope', () => {
  it('every devflow: reference in a plugin corpus resolves inside skills ∪ requires', async () => {
    const violations: string[] = [];
    for (const plugin of DEVFLOW_PLUGINS) {
      const scope = skillsOf([plugin]);
      for (const ref of await collectPluginRefs(plugin)) {
        if (resolveRef(ref, scope) === 'out-of-scope') {
          violations.push(`${plugin.name}: ${ref.raw} referenced by ${ref.file}`);
        }
      }
    }
    expect(
      violations,
      'Every devflow: skill reference reachable from a plugin must resolve inside that ' +
      "plugin's skills ∪ requires. Add the skill to the owning plugin's requires: in " +
      `src/core/plugins.ts, or classify it in TEMPLATE_SKILL_REFS:\n  ${violations.join('\n  ')}`,
    ).toEqual([]);
  });

  it('known-bad probe: an undeclared reference in a synthetic corpus is caught', () => {
    const refs = collectSkillRefs(`Load via Skill(skill="${NS}undeclared").`, 'synthetic.md');
    expect(refs.map(r => r.raw)).toEqual([`${NS}undeclared`]);
    expect(resolveRef(refs[0], new Set(['security']))).toBe('out-of-scope');
  });

  it('known-bad probe: the two non-skill devflow: spellings are classified out, a typo is not', () => {
    const body = [
      `See \`/${NS}plan\` for the planning pass.`,
      `<!-- ${NS}review-summary ts:{TS} -->`,
      `Load \`${NS}securty\` for the security pass.`,
    ].join('\n');
    expect(collectSkillRefs(body, 'synthetic.md').map(r => r.raw)).toEqual([`${NS}securty`]);
  });
});

// ---------------------------------------------------------------------------
// Reverse: nothing in requires is unreferenced
// ---------------------------------------------------------------------------

/**
 * Named collector: the `requires` entries of one plugin that nothing in that
 * plugin's corpus references.
 *
 * Extracted so the known-bad probe can drive THE SAME predicate the live arm
 * drives. The probe it replaced asserted only that
 * `collectPluginRefs({empty plugin})` does not contain a made-up name — which an
 * empty corpus satisfies tautologically, so it passed for a gutted collector,
 * never constructed a violation, and never exercised the loop or its
 * `requires.length === 0` skip.
 */
async function collectDeadRequires(plugin: PluginDefinition, bodies?: ReadonlyMap<string, string>): Promise<string[]> {
  if (plugin.requires.length === 0) return [];
  const referenced = new Set((await collectPluginRefs(plugin, bodies)).map(r => r.token));
  return plugin.requires
    .filter(required => !referenced.has(required))
    .map(required => `${plugin.name}: requires '${required}' but nothing in its corpus references it`);
}

describe('requires closure (reverse): no requires entry is dead weight', () => {
  it('every requires entry is referenced somewhere in its plugin corpus', async () => {
    const violations: string[] = [];
    for (const plugin of DEVFLOW_PLUGINS) {
      violations.push(...await collectDeadRequires(plugin));
    }
    expect(
      violations,
      'A requires entry nothing references installs a skill for no reason. Remove it, or ' +
      `reference it from a command, agent or skill body:\n  ${violations.join('\n  ')}`,
    ).toEqual([]);
  });

  it('known-bad probe: the collector discriminates a dead entry from a live one', async () => {
    // Built from a REAL plugin, so the corpus is non-empty and the probe cannot
    // pass by having nothing to scan. Its own requires list is kept WHOLE — the
    // scan's scope is `skills ∪ requires`, so dropping entries would shrink the
    // corpus and report live entries as dead for the wrong reason. One extra
    // entry nothing can reference is added, and the collector must name exactly
    // that one out of the several it is handed.
    const base = DEVFLOW_PLUGINS.find(
      plugin => plugin.requires.length > 0 && (plugin.commands.length > 0 || plugin.agents.length > 0),
    );
    expect(base, 'the probe needs a registry plugin with a corpus and a requires list').toBeDefined();
    expect(base!.requires.length, 'the live half of the discrimination needs entries').toBeGreaterThan(0);

    const dead = 'nonexistent-skill';
    const synthetic: PluginDefinition = { ...base!, requires: [...base!.requires, dead] };

    expect(
      await collectDeadRequires(synthetic),
      `exactly the unreferenced entry is reported; the ${base!.requires.length} referenced ones are not`,
    ).toEqual([`${base!.name}: requires '${dead}' but nothing in its corpus references it`]);
  });

  it('reports the plan git requirement as unread when Track no longer names it', async () => {
    const plan = DEVFLOW_PLUGINS.find(plugin => plugin.name === 'devflow-plan');
    if (plan === undefined) throw new Error('The plan plugin is absent');
    const trackPath = path.join(ROOT, 'dist', 'agents', 'track.md');
    const track = await fs.readFile(trackPath, 'utf-8');
    const bodies = new Map([[trackPath, track.replaceAll(`${NS}git`, 'git')]]);

    expect(await collectDeadRequires(plan)).toEqual([]);
    expect(await collectDeadRequires(plan, bodies)).toEqual([
      "devflow-plan: requires 'git' but nothing in its corpus references it",
    ]);
  });

  it('known-bad probe: a requires entry with NO corpus to reach it is reported', async () => {
    // The other shape the arm has to catch: a plugin that installs a skill it has
    // no command, agent or skill body that could ever reference.
    const synthetic: PluginDefinition = {
      name: 'devflow-synthetic',
      description: 'probe',
      commands: [],
      agents: [],
      skills: [],
      requires: ['nonexistent-skill'],
      rules: [],
    };
    expect(await collectDeadRequires(synthetic)).toEqual([
      "devflow-synthetic: requires 'nonexistent-skill' but nothing in its corpus references it",
    ]);
  });

  it('known-bad probe: an empty requires list is skipped, not reported as clean by accident', async () => {
    const synthetic: PluginDefinition = {
      name: 'devflow-synthetic',
      description: 'probe',
      commands: [],
      agents: [],
      skills: [],
      requires: [],
      rules: [],
    };
    expect(await collectDeadRequires(synthetic)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Structural: what may and may not appear in requires
// ---------------------------------------------------------------------------

describe('requires structure', () => {
  it('every requires entry is a known registry skill', () => {
    const known = new Set(getAllSkillNames());
    const unknown = DEVFLOW_PLUGINS.flatMap(p =>
      p.requires.filter(r => !known.has(r)).map(r => `${p.name}: ${r}`));
    expect(unknown, `requires entries must name registry skills:\n  ${unknown.join('\n  ')}`).toEqual([]);
  });

  it('requires is disjoint from skills — a plugin never requires what it owns', () => {
    const overlap = DEVFLOW_PLUGINS.flatMap(p =>
      p.requires.filter(r => p.skills.includes(r)).map(r => `${p.name}: ${r}`));
    expect(overlap, `owned skills must not be restated in requires:\n  ${overlap.join('\n  ')}`).toEqual([]);
  });

  it('no feature-owned skill appears in any requires (compliance is never plugin-scoped)', () => {
    const leaked = DEVFLOW_PLUGINS.flatMap(p =>
      p.requires.filter(r => (FEATURE_OWNED_SKILLS as readonly string[]).includes(r)).map(r => `${p.name}: ${r}`));
    expect(leaked, `feature-owned skills are installed by their feature, never by a plugin:\n  ${leaked.join('\n  ')}`).toEqual([]);
  });

  it('no presence-gated language skill appears in any requires (AC-25)', () => {
    const leaked = DEVFLOW_PLUGINS.flatMap(p =>
      p.requires.filter(r => (PRESENCE_GATED_SKILLS as readonly string[]).includes(r)).map(r => `${p.name}: ${r}`));
    expect(
      leaked,
      'Language skills ship with optional plugins and are stamped at install time, never ' +
      `required:\n  ${leaked.join('\n  ')}`,
    ).toEqual([]);
  });

  it('/code-review stamp-gates every language focus before spawning it', async () => {
    // The counterpart of the arm above: language skills stay out of `requires`
    // ONLY because the command spawns a language focus solely when the installer
    // stamped it (D-LANGUAGE-FOCUS-STAMP). If this gate is ever removed,
    // `/code-review` spawns a Review agent whose pattern skill is not installed.
    // tests/guards/code-review-diff-gating.test.ts owns the gate's full wording
    // and tests/installer/language-stamp*.test.ts the installer side.
    const body = await fs.readFile(path.join(COMMANDS_DIR, 'code-review.md'), 'utf-8');
    const stamps = body.split('\n').filter(line => line.startsWith('Installed language focuses: '));
    expect(stamps, 'dist/commands/code-review.md must carry exactly one stamp line').toHaveLength(1);
    const gate = body.split('\n').find(line => line.includes('**Language focus stamp.**'));
    expect(gate, 'dist/commands/code-review.md must carry the language focus stamp paragraph').toBeDefined();
    expect(body).toContain(
      'A language focus is spawned only when its file-type condition above fires AND its name appears in that stamped line.',
    );
    // The probe it replaced is gone: no command tests for an installed skill file.
    expect(body).not.toMatch(/test -f [^\n]*skills\/devflow:/);
    for (const focus of PRESENCE_GATED_SKILLS) {
      expect(gate, `the gate must name the ${focus} focus`).toContain(`\`${focus}\``);
      expect(
        body.includes(`| ${focus} | stamp-gated | diff-${focus}.patch |`),
        `the Phase 2 spawn table must mark ${focus} stamp-gated, not merely conditional`,
      ).toBe(true);
    }
  });

  it('PRESENCE_GATED_SKILLS is exactly the command-less optional plugins\' skills', () => {
    const expected = DEVFLOW_PLUGINS
      .filter(p => p.optional === true && p.commands.length === 0)
      .flatMap(p => p.skills)
      .sort();
    expect([...PRESENCE_GATED_SKILLS].sort()).toEqual(expected);
    expect(PRESENCE_GATED_SKILLS.length, 'derived set must be non-empty').toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Curation-gated skills: the closure reasons over the curation-on variant
// ---------------------------------------------------------------------------

/**
 * D-LEARNING-VARIANT-INSTALL: a curation-off machine does not install the skills in
 * CURATION_GATED_SKILLS, yet every arm above reasons over the curation-ON variant
 * (dist/commands, dist/agents), where those skills are referenced and therefore
 * required. That is deliberate and pinned here, in both directions:
 *
 *   - the on variant is the superset, so a gated skill is a `requires` entry like any
 *     other and the forward and reverse arms above hold for it unchanged;
 *   - the prompts a curation-off machine actually installs (the off variant where one
 *     exists, the one file otherwise, in the installer's own source order) reference
 *     no gated skill, so the skill's absence there leaves no dangling reference.
 *
 * The skill being ABSENT under curation off is therefore explicit rather than an
 * accident of the closure: it is a machine-switch condition on top of the selection.
 */

/** Named collector: references in the prompts a curation-off machine installs. */
async function collectCurationOffInstalledRefs(): Promise<RawRef[]> {
  const files: string[] = [];
  const commandNames = new Set(DEVFLOW_PLUGINS.flatMap(p => p.commands.map(c => c.replace(/^\//, ''))));
  for (const name of commandNames) {
    for (const dir of commandSourceDirs({ ...ALL_SWITCHES_ON, curation: false }, ROOT)) {
      const candidate = path.join(dir, `${name}.md`);
      if (await fs.access(candidate).then(() => true, () => false)) { files.push(candidate); break; }
    }
  }
  const agentNames = new Set(DEVFLOW_PLUGINS.flatMap(p => p.agents));
  for (const name of agentNames) {
    for (const dir of agentSourceDirs(ROOT, { ...ALL_SWITCHES_ON, curation: false })) {
      const candidate = path.join(dir, `${name}.md`);
      if (await fs.access(candidate).then(() => true, () => false)) { files.push(candidate); break; }
    }
  }
  return readRefs(files);
}

/** Named predicate: the references that point at a skill a curation-off machine does not install. */
function danglingUnderCurationOff(refs: readonly RawRef[]): string[] {
  const gated = new Set<string>(CURATION_GATED_SKILLS);
  return refs.filter(r => gated.has(r.token)).map(r => `${r.raw} in ${r.file}`);
}

describe('curation-gated skills (AC-148)', () => {
  it('every gated skill is a registry skill that a plugin requires, and the curation-on corpus references it', async () => {
    expect(CURATION_GATED_SKILLS.length, 'the gated set is not empty').toBeGreaterThan(0);
    const known = new Set(getAllSkillNames());
    for (const skill of CURATION_GATED_SKILLS) {
      expect(known.has(skill), `${skill} is a registry skill`).toBe(true);
      expect(
        DEVFLOW_PLUGINS.some(p => p.requires.includes(skill)),
        `${skill} stays in at least one plugin's requires: the closure reasons over the curation-on variant`,
      ).toBe(true);
      const onRefs = await readRefs([
        ...await walkMarkdown(COMMANDS_DIR),
        ...await walkMarkdown(path.join(ROOT, 'dist', 'agents')),
      ]);
      expect(onRefs.some(r => r.token === skill), `the curation-on corpus references ${skill} (non-vacuity)`).toBe(true);
    }
  });

  it('no prompt a curation-off machine installs references a skill it does not install', async () => {
    const refs = await collectCurationOffInstalledRefs();
    expect(refs.length, 'the off corpus was read (non-vacuity)').toBeGreaterThan(50);
    expect(
      danglingUnderCurationOff(refs),
      'A prompt installed with curation off must not point at a curation-gated skill: ' +
      'give the host a curation arm so its off variant drops the reference.',
    ).toEqual([]);
  });

  it('known-bad probe: a curation-off corpus naming the skill is reported', () => {
    const refs = collectSkillRefs(`Load via Skill(skill="${NS}${CURATION_GATED_SKILLS[0]}").`, 'synthetic-off.md');
    expect(danglingUnderCurationOff(refs)).toEqual([`${NS}${CURATION_GATED_SKILLS[0]} in synthetic-off.md`]);
    expect(danglingUnderCurationOff(collectSkillRefs(`Load via Skill(skill="${NS}security").`, 'synthetic-off.md'))).toEqual([]);
  });

  it('a gated skill is neither feature-owned nor presence-gated: its plugins own and require it normally', () => {
    for (const skill of CURATION_GATED_SKILLS) {
      expect((FEATURE_OWNED_SKILLS as readonly string[]).includes(skill)).toBe(false);
      expect(PRESENCE_GATED_SKILLS.includes(skill)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Compliance-off prompts: the forward closure reads the files a compliance-off machine installs
// ---------------------------------------------------------------------------

/**
 * #648: a compliance-off machine installs the compliance-off file of each host that carries a
 * compliance arm (and the both-off file when it also carries a curation arm), in the installer's
 * own source order. Every arm above reads the all-on variant, so a reference that an off arm adds
 * would escape them. The forward arm runs here over the files each variant installs.
 *
 * The reverse arm needs no off twin: an off prompt only ever drops text from the on variant, so
 * a `requires` entry the on corpus references stays referenced.
 */
const COMPLIANCE_OFF_SWITCHES: ReadonlyArray<readonly [string, VariantSwitches]> = [
  ['compliance off', { ...ALL_SWITCHES_ON, compliance: false }],
  ['both off', { ...ALL_SWITCHES_ON, curation: false, compliance: false }],
];

/** The command and agent files one plugin installs under the given switches, each from the first directory that holds it. */
async function installedPromptFiles(plugin: PluginDefinition, switches: VariantSwitches): Promise<string[]> {
  const files: string[] = [];
  const pick = async (dirs: readonly string[], name: string): Promise<void> => {
    for (const dir of dirs) {
      const candidate = path.join(dir, `${name}.md`);
      if (await fs.access(candidate).then(() => true, () => false)) { files.push(candidate); return; }
    }
  };
  for (const command of plugin.commands) await pick(commandSourceDirs(switches, ROOT), command.replace(/^\//, ''));
  for (const agent of plugin.agents) await pick(agentSourceDirs(ROOT, switches), agent);
  return files;
}

/** Named collector: references in the prompts of every plugin that no scope of its own covers, under the given switches. */
async function collectOutOfScopeRefs(switches: VariantSwitches): Promise<{ read: RawRef[]; dangling: string[] }> {
  const read: RawRef[] = [];
  const dangling: string[] = [];
  for (const plugin of DEVFLOW_PLUGINS) {
    const scope = skillsOf([plugin]);
    const refs = await readRefs(await installedPromptFiles(plugin, switches));
    read.push(...refs);
    for (const ref of refs) {
      if (resolveRef(ref, scope) === 'out-of-scope') dangling.push(`${plugin.name}: ${ref.raw} referenced by ${ref.file}`);
    }
  }
  return { read, dangling };
}

describe('compliance-off prompts: every skill reference resolves in its plugin scope (#648)', () => {
  it.each(COMPLIANCE_OFF_SWITCHES)('the prompts a %s machine installs reference only in-scope skills', async (_label, switches) => {
    const { read, dangling } = await collectOutOfScopeRefs(switches);
    expect(read.length, 'the off corpus was read (non-vacuity)').toBeGreaterThan(50);
    expect(dangling).toEqual([]);
  });

  it('the corpus reads the compliance-off files of the rostered commands, and the both-off files too', async () => {
    const implement = DEVFLOW_PLUGINS.find(p => p.commands.includes('/implement'));
    expect(implement, 'a plugin owns /implement').toBeDefined();
    const [off, both] = await Promise.all(COMPLIANCE_OFF_SWITCHES.map(([, switches]) => installedPromptFiles(implement!, switches)));
    const rel = (files: readonly string[]): string[] => files.map(f => path.relative(ROOT, f));
    expect(rel(off), 'compliance off installs the compliance-off file').toContain('dist/compliance-off/commands/implement.md');
    expect(rel(both), 'both off installs the both-off file').toContain('dist/curation-compliance-off/commands/implement.md');
  });

  it('known-bad probe: a reference an off arm adds without a requires entry is reported', () => {
    const plugin = DEVFLOW_PLUGINS.find(p => p.commands.includes('/implement'))!;
    const scope = skillsOf([plugin]);
    const refs = collectSkillRefs(`Load via Skill(skill="${NS}undeclared").`, 'synthetic-off.md');
    expect(refs.map(r => resolveRef(r, scope))).toEqual(['out-of-scope']);
  });
});

// ---------------------------------------------------------------------------
// Tdd-gated skills: the closure reasons over the tdd-on variant, and the tdd-off files resolve too
// ---------------------------------------------------------------------------

/**
 * #758: a tdd-off machine does not install the skills in TDD_GATED_SKILLS, and its Code agent is the
 * tdd-off file, which preloads none. The arms above read the tdd-on variant, where the skill is
 * referenced and therefore required, so a gated skill stays in `requires` like any other. The forward
 * arm runs here over the files each tdd-off machine installs, in the installer's own source order:
 * none of them may name a gated skill, and every reference must still resolve in its plugin scope.
 */
const TDD_OFF_SWITCHES: ReadonlyArray<readonly [string, VariantSwitches]> = [
  ['tdd off', { ...ALL_SWITCHES_ON, tdd: false }],
  ['curation and tdd off', { ...ALL_SWITCHES_ON, curation: false, tdd: false }],
  ['compliance and tdd off', { ...ALL_SWITCHES_ON, compliance: false, tdd: false }],
  ['every axis off', { curation: false, compliance: false, tdd: false, design: false }],
];

/** Named predicate: the references that point at a skill a tdd-off machine does not install. */
function danglingUnderTddOff(refs: readonly RawRef[]): string[] {
  const gated = new Set<string>(TDD_GATED_SKILLS);
  return refs.filter(r => gated.has(r.token)).map(r => `${r.raw} in ${r.file}`);
}

describe('tdd-gated skills (#758)', () => {
  it('every gated skill is a registry skill that a plugin requires, and the tdd-on corpus references it', async () => {
    expect(TDD_GATED_SKILLS.length, 'the gated set is not empty').toBeGreaterThan(0);
    const known = new Set(getAllSkillNames());
    const onRefs = await readRefs([
      ...await walkMarkdown(COMMANDS_DIR),
      ...await walkMarkdown(path.join(ROOT, 'dist', 'agents')),
    ]);
    for (const skill of TDD_GATED_SKILLS) {
      expect(known.has(skill), `${skill} is a registry skill`).toBe(true);
      expect(
        DEVFLOW_PLUGINS.some(p => p.requires.includes(skill) || p.skills.includes(skill)),
        `${skill} stays in at least one plugin's skills or requires: the closure reasons over the tdd-on variant`,
      ).toBe(true);
      expect(onRefs.some(r => r.token === skill), `the tdd-on corpus references ${skill} (non-vacuity)`).toBe(true);
    }
  });

  it.each(TDD_OFF_SWITCHES)('the prompts a %s machine installs name no tdd-gated skill and reference only in-scope skills', async (_label, switches) => {
    const { read, dangling } = await collectOutOfScopeRefs(switches);
    expect(read.length, 'the off corpus was read (non-vacuity)').toBeGreaterThan(50);
    expect(
      danglingUnderTddOff(read),
      'A prompt installed with tdd off must not point at a tdd-gated skill: give the host a tdd arm so its off variant drops the reference.',
    ).toEqual([]);
    expect(dangling).toEqual([]);
  });

  it('the corpus reads the tdd-off Code file on a tdd-off machine and the curation-tdd-off file when curation is off too', async () => {
    const code = DEVFLOW_PLUGINS.find(p => p.agents.includes('code'));
    expect(code, 'a plugin owns the Code agent').toBeDefined();
    const [tddOff, curationTddOff, onFile] = await Promise.all([
      installedPromptFiles(code!, TDD_OFF_SWITCHES[0][1]),
      installedPromptFiles(code!, TDD_OFF_SWITCHES[1][1]),
      installedPromptFiles(code!, ALL_SWITCHES_ON),
    ]);
    const rel = (files: readonly string[]): string[] => files.map(f => path.relative(ROOT, f));
    expect(rel(tddOff)).toContain('dist/tdd-off/agents/code.md');
    expect(rel(curationTddOff)).toContain('dist/curation-tdd-off/agents/code.md');
    expect(rel(onFile), 'the tdd-on machine installs the plain file').toContain('dist/agents/code.md');
  });

  it('known-bad probe: a tdd-off corpus naming the skill is reported', () => {
    const refs = collectSkillRefs(`Load via Skill(skill="${NS}${TDD_GATED_SKILLS[0]}").`, 'synthetic-off.md');
    expect(danglingUnderTddOff(refs)).toEqual([`${NS}${TDD_GATED_SKILLS[0]} in synthetic-off.md`]);
    expect(danglingUnderTddOff(collectSkillRefs(`Load via Skill(skill="${NS}security").`, 'synthetic-off.md'))).toEqual([]);
  });

  it('a gated skill is neither feature-owned nor presence-gated: its plugins own it normally', () => {
    for (const skill of TDD_GATED_SKILLS) {
      expect((FEATURE_OWNED_SKILLS as readonly string[]).includes(skill)).toBe(false);
      expect(PRESENCE_GATED_SKILLS.includes(skill)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// The classified exception, and the non-vacuity floor
// ---------------------------------------------------------------------------

describe('classified template exception', () => {
  it('every declared template literal still occurs in the corpus (no stale exemption)', async () => {
    const bodies: string[] = [];
    for (const dir of [COMMANDS_DIR, ...AGENT_DIRS, SKILLS_DIR]) {
      for (const file of await walkMarkdown(dir)) bodies.push(await fs.readFile(file, 'utf-8'));
    }
    const corpus = bodies.join('\n');
    for (const template of TEMPLATE_SKILL_REFS) {
      expect(
        corpus.includes(template.literal),
        `TEMPLATE_SKILL_REFS declares "${template.literal}" but nothing writes it — a stale ` +
        'exemption is an exemption nobody can lose.',
      ).toBe(true);
    }
  });

  it('the exception is the ONE prefix-less template: every other template resolves by prefix', () => {
    for (const template of TEMPLATE_SKILL_REFS) {
      const token = template.literal.slice('devflow:'.length);
      expect(
        token.indexOf('{'),
        `"${template.literal}" has a literal prefix and therefore resolves without an exemption`,
      ).toBe(0);
    }
  });

  it(`the corpus carries at least ${REF_TOKEN_FLOOR} distinct skill references (non-vacuity)`, async () => {
    const distinct = new Set<string>();
    for (const dir of [COMMANDS_DIR, ...AGENT_DIRS, SKILLS_DIR]) {
      for (const file of await walkMarkdown(dir)) {
        const body = await fs.readFile(file, 'utf-8');
        for (const ref of collectSkillRefs(body, file)) distinct.add(ref.raw);
      }
    }
    expect(
      distinct.size,
      'A scanner that stopped matching would make both arms pass over an empty corpus.',
    ).toBeGreaterThanOrEqual(REF_TOKEN_FLOOR);
  });
});
