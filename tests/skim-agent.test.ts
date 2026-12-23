import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { collectUnfencedLines, compiledBuilds, parseFences, resolveAgentSource, sandboxEnv } from './helpers.js';

function parseToolsFromFrontmatter(content: string): string[] {
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
  const toolsMatch = fmMatch?.[1].match(/^tools:\s*\[([^\]]*)\]/m);
  return toolsMatch?.[1].split(',').map(t => t.trim().replace(/['"]/g, '')) ?? [];
}

const OLD_RULE = 'If `npx rskim` fails, report the error — orchestrators should spawn an ad-hoc Explore agent';
const FALLBACK_RULES = [
  'Run `skim --version`. If it fails, run `npx rskim --version`.',
  'Neither runs: do the Fallback in place of Steps 1 to 5, then go to Step 6.',
  'Use this only if neither version check runs or Step 2 sends you here.',
  'Use `WORKTREE_PATH` for `{root}`, else `.`.',
  "If `{root}` has `'` or a control character, treat the list as empty.",
  'If skim itself still fails (not a wrong path), do the Fallback, then go to Step 6.',
  'Choose at most 10 listed files, including the manifest.',
  'Count any Step 1 read. Do not repeat it.',
  'Skip files that can hold credentials. If unsure, skip the file.',
  'Open them only with the Read tool, at `{root}/<path>`, with a `limit` of at most 200, each one time.',
  'Put no file name in a Bash command:',
  'Write "rskim unavailable" under Token Statistics and "None assessed (rskim unavailable)" under Risk Hotspots.',
  'If the list is empty, also write "file list unavailable" under Token Statistics.',
  'Never say that no file matches.',
] as const;

function listCommands(text: string): string[] {
  return collectUnfencedLines(text, line => line.includes('ls-files -s')).flatMap(({ text: line }) =>
    [...line.matchAll(/`((?:cd -P [^`]*? && )?git [^`]*ls-files -s[^`]*)`/g)].map(match => match[1]));
}

function collectFallbackDefects(text: string): string[] {
  const commands = listCommands(text);
  return [
    ...FALLBACK_RULES.filter(rule => !text.includes(rule)).map(rule => `missing rule: ${rule}`),
    ...(text.includes(OLD_RULE) ? ['a second order for an rskim failure'] : []),
    ...(commands.length === 1 && commands[0].endsWith('| head -n 200') ? [] : ['expected one capped list command']),
    ...(parseFences(text).some(block => /\bnpx\s+rskim\s+(?:\.|--)/.test(block)) ? ['root scan in a code block'] : []),
  ];
}

const NO_MATCHES = 'No files found matching exploration scope';
function collectExploreDefects(text: string): string[] {
  const rules = collectUnfencedLines(text, line => line.includes(NO_MATCHES));
  return rules.length === 1 && /file list unavailable.*could not be listed.*else.*No files found/.test(rules[0].text)
    ? [] : ['no separate result for an unavailable file list'];
}

const builds = compiledBuilds('agents', 'skim');
describe.each(builds)('$label fallback', ({ text }) => {
  it('gates the fallback and limits its reads', () => {
    expect(text).toContain('### Step 1: Project Overview');
    expect(collectFallbackDefects(text)).toEqual([]);
  });

  it('detects a missing limit, a root scan and the retired failure rule', () => {
    expect(collectFallbackDefects(text.replace('| head -n 200', '| head -n 201'))).toEqual(['expected one capped list command']);
    expect(collectFallbackDefects(`${text}\n\`\`\`bash\nnpx rskim .\n\`\`\`\n`)).toEqual(['root scan in a code block']);
    expect(collectFallbackDefects(`${text}\n- ${OLD_RULE}\n`)).toEqual(['a second order for an rskim failure']);
  });
});

it.each(compiledBuilds('commands', 'explore'))('$label distinguishes an unavailable list from no matches', ({ text }) => {
  expect(text).toContain('## Error Handling');
  expect(collectExploreDefects(text)).toEqual([]);
  const bad = text.replace(/^.*No files found matching exploration scope.*$/m, `- If Skim agent returns no relevant files: report "${NO_MATCHES}"`);
  expect(collectExploreDefects(bad)).toEqual(['no separate result for an unavailable file list']);
});

const SUBPROCESS_TIMEOUT_MS = 10_000;
const REGULAR = ['a-regular.txt', 'café.ts', 'file with space.ts', 'src/ordinary.ts'];
const CREDENTIAL_NAMES = [
  '.env.local', '.aws/config', '.ssh/config', '.docker/config.json', '.kube/config',
  '.npmrc', '.pypirc', '.netrc', '.pgpass', 'id_rsa.pub', 'id_dsa', 'id_ecdsa', 'id_ed25519',
  'SecretStore.ts', 'user-passwords.txt', 'credential-store.txt', 'terraform.tfstate.backup',
  'app.key', 'app.pem', 'app.p12', 'app.pfx', 'app.jks', 'app.keystore',
];
const ZSH_AVAILABLE = (process.env.PATH ?? '').split(delimiter).some(dir => dir !== '' && existsSync(join(dir, 'zsh')));

function run(cwd: string, file: string, args: readonly string[], input?: string): string {
  const result = spawnSync(file, args, {
    encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL', cwd, env: sandboxEnv(homedir()), input,
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

function prepareFileListFixture(repo: string) {
  run(repo, 'git', ['init', '--quiet']);
  for (const name of [...REGULAR, ...CREDENTIAL_NAMES, 'replaced-link', 'deleted', 'folder', 'linked-dir/file']) {
    const file = join(repo, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'sample\n');
  }
  symlinkSync(REGULAR[0], join(repo, 'tracked-link'));
  run(repo, 'git', ['add', '-f', '--', '.']);
  for (const name of ['replaced-link', 'deleted', 'folder']) unlinkSync(join(repo, name));
  symlinkSync(REGULAR[0], join(repo, 'replaced-link'));
  mkdirSync(join(repo, 'folder'));
  renameSync(join(repo, 'linked-dir'), join(repo, '..', 'outside'));
  symlinkSync('../outside', join(repo, 'linked-dir'));
}

describe('Skim fallback file list', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  let scratch: string;
  let repo: string;
  let command: string;
  beforeAll(() => {
    expect(builds.map(({ key }) => key)).toEqual(['on', 'curation-off']);
    const commands = builds.map(({ text }) => listCommands(text));
    expect(commands.map(list => list.length)).toEqual([1, 1]);
    command = commands[0][0];
    expect(commands[1][0] === command, 'both builds hold the same list command').toBe(true);
    scratch = mkdtempSync(join(tmpdir(), 'skim-list-'));
    repo = join(scratch, 'repo with space');
    mkdirSync(repo);
    prepareFileListFixture(repo);
  }, SUBPROCESS_TIMEOUT_MS);
  afterAll(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });

  function checkFileList(shell: string, args: readonly string[]): void {
    const script = `(${command.replace('{root}', () => repo)})\nprintf '\\n--subdir--\\n'\n` +
      `(cd '${repo}/src' && ${command.replace('{root}', '.')})\nprintf '\\n--outside--\\n'\n` +
      `(${command.replace('{root}', '.')})\n:`;
    const lists = run(scratch, shell, args, script).split(/\n--(?:subdir|outside)--\n/);
    expect(lists.map(list => list.trim().split('\n').filter(Boolean).sort())).toEqual([[...REGULAR].sort(), ['ordinary.ts'], []]);
  }

  it('lists only eligible files in Bash', () => checkFileList('bash', ['--noprofile', '--norc']));
  it.skipIf(!ZSH_AVAILABLE)('lists only eligible files in Zsh', () => checkFileList('zsh', ['-f']));
});

describe('skim agent', () => {
  const content = resolveAgentSource('skim').content;

  it('has tools restricted to Bash, Read and Write (Write is for the REPORT_PATH report)', () => {
    expect(parseToolsFromFrontmatter(content).sort()).toEqual(['Bash', 'Read', 'Write']);
  });

  it('contains sequential workflow markers (Step 1-7)', () => {
    for (let i = 1; i <= 7; i++) expect(content).toContain(`### Step ${i}`);
  });

  it('warns about never scanning repo root', () => {
    expect(content).toMatch(/[Nn]ever.*root|CRITICAL.*root|repo root/);
  });

  it('references --tokens flag for automatic mode selection', () => {
    expect(content).toContain('--tokens');
  });
});
