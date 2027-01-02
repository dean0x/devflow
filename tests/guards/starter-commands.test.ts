import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  CURATION_GATED_AGENTS, CURATION_GATED_SKILLS, DEVFLOW_PLUGINS, FEATURE_OWNED_SKILLS,
  TEMPLATE_SKILL_REFS, getAllSkillNames, skillFolderName, skillsOf,
} from '../../src/core/plugins.js';
import {
  collectSkillRefs, managedCliArgs, normalizeAgentName, requireBuiltCli, requireDistFile,
  sandboxEnv, spawnedRegistryNames,
} from '../helpers.js';

const SUBPROCESS_TIMEOUT_MS = 60_000;
const CLI_PATH = requireBuiltCli();

function stop(child: ReturnType<typeof spawn>): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    child.kill('SIGKILL');
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
  }
}

async function init(home: string, args: readonly string[]): Promise<void> {
  const child = spawn(process.execPath, managedCliArgs([
    CLI_PATH, 'init', '--recommended', '--security', 'none', '--no-archive',
    '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge', '--no-rules', ...args,
  ]), {
    cwd: home, env: sandboxEnv(home), detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  child.stderr.on('data', chunk => { output += String(chunk); });
  const timer = setTimeout(() => stop(child), SUBPROCESS_TIMEOUT_MS);
  try {
    const [status] = await once(child, 'close');
    expect(status, output).toBe(0);
  } finally {
    clearTimeout(timer);
    stop(child);
  }
}

/** Match direct advice, not a reference to a file producer or a parser. */
function collectMissingCommandAdvice(body: string, available: ReadonlySet<string>): string[] {
  const advice = /\b(?:(if installed), )?(?:run |use |type |suggest |start |restart |suggested next step: )`?\/devflow:([a-z][a-z-]*)/gi;
  return [...body.matchAll(advice)].flatMap(([, condition, name]) => (
    condition || available.has(name) ? [] : [`/devflow:${name}`]
  ));
}

async function installedNames(root: string): Promise<string[]> {
  try {
    return (await readdir(root)).sort();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

it.each([
  { label: 'starter commands', args: [], names: ['devflow-plan', 'devflow-implement', 'devflow-code-review', 'devflow-resolve'] },
  { label: 'resolve alone', args: ['--plugin=resolve'], names: ['devflow-resolve'] },
  { label: 'Go alone', args: ['--plugin=go'], names: ['devflow-go'] },
])('installs the files and keeps advice valid for $label', async ({ args, names }) => {
  const home = await mkdtemp(join(tmpdir(), 'devflow-starter-'));
  const claudeDir = join(home, '.claude');
  try {
    await mkdir(claudeDir);
    await init(home, args);
    const plugins = DEVFLOW_PLUGINS.filter(plugin => names.includes(plugin.name) || plugin.name === 'devflow-core-skills');
    expect(plugins.map(plugin => plugin.name)).toEqual(['devflow-core-skills', ...names]);

    const commands = plugins.flatMap(plugin => plugin.commands.map(name => `${name.slice(1)}.md`)).sort();
    const commandRoot = join(claudeDir, 'commands', 'devflow');
    const installed = await installedNames(commandRoot);
    expect(installed).toEqual(commands);
    const available = new Set(installed.map(file => file.slice(0, -'.md'.length)));

    const gatedAgents: readonly string[] = CURATION_GATED_AGENTS;
    const agents = new Set(plugins.flatMap(plugin => plugin.agents).filter(name => !gatedAgents.includes(name)));
    expect(await installedNames(join(claudeDir, 'agents', 'devflow'))).toEqual([...agents].map(name => `${name}.md`).sort());
    const agentTypes = new Set([...agents].map(normalizeAgentName));

    const gatedSkills: readonly string[] = CURATION_GATED_SKILLS;
    const skills = new Set([...skillsOf(plugins), ...FEATURE_OWNED_SKILLS].filter(name => !gatedSkills.includes(name)));
    expect(await installedNames(join(claudeDir, 'skills'))).toEqual([...skills].map(skillFolderName).sort());
    expect(skills.size).toBeGreaterThan(0);
    expect(skills.size).toBeLessThan(getAllSkillNames().length);
    for (const skill of skills) {
      await expect(readFile(join(claudeDir, 'skills', skillFolderName(skill), 'SKILL.md'), 'utf8'))
        .resolves.not.toBe('');
    }

    for (const command of installed) {
      const body = await readFile(join(commandRoot, command), 'utf8');
      const spawned = spawnedRegistryNames(body);
      expect(spawned.size, command).toBeGreaterThan(0);
      for (const agent of spawned) expect(agentTypes, command).toContain(agent);
      const refs = collectSkillRefs(body, command).filter(ref => !TEMPLATE_SKILL_REFS.some(t => t.literal === ref.raw));
      expect(refs.length, command).toBeGreaterThan(0);
      for (const ref of refs) expect(skills, command).toContain(ref.token);
      expect(collectMissingCommandAdvice(body, available), command).toEqual([]);
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, SUBPROCESS_TIMEOUT_MS + 5_000);

it.each(['plan', 'implement', 'code-review', 'debug', 'bug-analysis'])('keeps advice valid when %s is installed alone', command => {
  const body = requireDistFile(`${command}.md`);
  expect(body.length).toBeGreaterThan(0);
  expect(collectMissingCommandAdvice(body, new Set([command]))).toEqual([]);
});

it('reports advice for a missing command, not an optional step or a parser contract', () => {
  const body = [
    'Run `/devflow:bug-analysis` first.',
    'Suggested next step: `/devflow:implement`.',
    'If installed, run `/devflow:code-review`.',
    '**Parser contract:** `/devflow:code-review` reads these labels.',
    'Run `/devflow:resolve` again.',
  ].join('\n');
  expect(collectMissingCommandAdvice(body, new Set(['resolve'])))
    .toEqual(['/devflow:bug-analysis', '/devflow:implement']);
});
