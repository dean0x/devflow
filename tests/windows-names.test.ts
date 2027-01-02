import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { managedCliArgs, requireBuiltCli, sandboxEnv, sandboxInheritedEnv } from './helpers.js';
import { isolatedEnv, TEMP_HOME_PREFIX } from './setup/home-isolation.js';
import { bashFor, HOOKS_DIR, probeSessionStartClaudeDir } from './shell-hooks-helpers.js';
import { isClaudeConfigPath } from '../src/core/paths.js';
import { getAllSkillNames, skillFolderName, skillNameOfFolder } from '../src/core/plugins.js';
import { LEGACY_SKILL_NAMES } from '../src/targets/claude-code/legacy.js';
import {
  devflowHookOwner, ensureHook, normalizeScriptCommand, scriptCommand, type HookMatcher, type Settings,
} from '../src/targets/claude-code/hooks.js';
import { limitHere } from '../src/core/windows-limits.js';
import { checkWindowsGitBash, type WindowsGitBashIO } from '../src/targets/claude-code/windows-git-bash.js';
import { copyPromptFile, installedPromptText } from '../src/targets/claude-code/prompt-text.js';
import { substituteSettingsTemplate } from '../src/targets/claude-code/post-install.js';
import { addHudStatusLine, removeHudStatusLine } from '../src/cli/commands/hud.js';
import { addCaptureHooks, removeCaptureHooks } from '../src/cli/commands/capture.js';
import { getClaudeDirectory, getDevFlowDirectory } from '../src/targets/claude-code/claude-paths.js';

const ROOT = join(import.meta.dirname, '..');
/** The characters that Windows refuses in a file name, without the path separators. */
const REFUSED_ON_WINDOWS = /[<>:"|?*]/;

describe('Git Bash before init on Windows', () => {
  const home = 'C:\\Users\\Long Name';
  const configured = 'D:\\My Git\\bin\\bash.exe';
  const standard = 'D:\\Programs\\Git\\bin\\bash.exe';
  const local = 'C:\\Users\\Long Name\\AppData\\Local\\Programs\\Git\\bin\\bash.exe';
  const portable = 'E:\\Portable Git\\bin\\bash.exe';
  const env = { USERPROFILE: home, CLAUDE_CODE_GIT_BASH_PATH: configured,
    ProgramFiles: 'D:\\Programs', LOCALAPPDATA: `${home}\\AppData\\Local`,
    PATH: '..\\Git\\cmd;\\Git\\cmd;"E:\\Portable Git\\cmd"' };
  const execPath = 'C:\\Program Files\\nodejs\\node.exe';
  function probe(overrides: Partial<WindowsGitBashIO> = {}) {
    const start = vi.fn<WindowsGitBashIO['start']>(() => ({ status: 0, stdout: JSON.stringify(home) }));
    return {
      start,
      result: checkWindowsGitBash(home, {
        env, execPath, isFile: file => file === configured,
        realDirectory: file => file === 'C:\\Users\\LONGNA~1' ? home : file,
        start, ...overrides,
      }),
    };
  }

  it.each([
    { files: [configured, standard, local, portable], expected: configured },
    { files: [standard, local, portable], expected: standard },
    { files: [local, 'E:\\Portable Git\\cmd\\git.exe', portable], expected: local },
    { files: ['E:\\Portable Git\\cmd\\git.exe', portable], expected: portable },
    { files: ['E:\\Portable Git\\bin\\git.exe', portable], search: 'E:\\Portable Git\\bin', expected: portable },
    { files: ['E:\\Portable Git\\mingw64\\bin\\git.exe', portable],
      search: '"E:\\Portable Git\\mingw64\\bin"', expected: portable },
  ])('uses Git Bash at $expected in search order', ({ files, expected, search }) => {
    const { result, start } = probe({ env: { ...env, PATH: search ?? env.PATH }, isFile: file => files.includes(file) });
    expect(result.ok).toBe(true);
    expect(start).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledWith(expected,
      ['--noprofile', '--norc', '-c', expect.stringContaining('"$HOME"'), expect.any(String), 'C:/Program Files/nodejs/node.exe'],
      expect.objectContaining({ timeout: 30_000 }));
  });

  it('does not use bare Bash or Git in relative or drive-relative PATH entries', () => {
    const { result, start } = probe({
      env: { ...env, LOCALAPPDATA: 'C:AppData', PATH: `..\\Git\\cmd;\\Git\\cmd;C:Git\\cmd;C:\\Windows\\System32` },
      isFile: file => !file.startsWith('D:'),
    });
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/Git for Windows.*CLAUDE_CODE_GIT_BASH_PATH/) });
    expect(start).not.toHaveBeenCalled();
  });

  it('compares real home folders and ignores case and an absent home drive', () => {
    const { result } = probe({
      env: { ...env, USERPROFILE: home.toLowerCase(), HOMEDRIVE: 'Z:' },
      start: () => ({ status: 0, stdout: JSON.stringify('C:\\Users\\LONGNA~1') }),
    });
    expect(result).toEqual({ ok: true, value: undefined });
  });

  it.each([
    { bashHome: 'H:\\Company Home', profile: home, other: 'H:\\Company Home' },
    { bashHome: home, profile: 'C:\\Other Profile', other: 'C:\\Other Profile' },
    { bashHome: home, profile: `${home}\\${'Long folder name\\'.repeat(8)}Profile`,
      other: `${home}\\${'Long folder name\\'.repeat(8)}Profile` },
  ])('names both homes when $other differs', ({ bashHome, profile, other }) => {
    const { result } = probe({ env: { ...env, USERPROFILE: profile, CLAUDE_CONFIG_DIR: 'C:\\Settings' },
      start: () => ({ status: 0, stdout: JSON.stringify(bashHome) }) });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain(home);
    expect(result.error).toContain(other);
    expect(result.error).toContain('HOME and USERPROFILE');
  });

  it.each(['/c/Users/Long Name', 'C:\\Missing', "C:\\Users\\O'Brien"])(
    'stops when Git Bash cannot use %s', (bashHome) => {
      const { result } = probe({
        start: () => ({ status: 0, stdout: JSON.stringify(bashHome) }),
        realDirectory: file => file === 'C:\\Missing' ? undefined : file,
      });
      expect(result).toEqual({ ok: false, error: expect.stringContaining('Git Bash cannot use') });
    },
  );

  it.each([
    { code: 'ETIMEDOUT', expected: { ok: true, value: expect.stringContaining('could not check the home folder') } },
    { code: 'ENOENT', expected: { ok: false, error: expect.stringContaining('Git Bash could not start') } },
  ])('reports $code from the home check', ({ code, expected }) => {
    const { result } = probe({ start: () => ({ status: null, stdout: '', error: Object.assign(new Error(code), { code }) }) });
    expect(result).toEqual(expected);
  });

  it('stops when Git Bash cannot start node', () => {
    const { result } = probe({ start: () => ({ status: 127, stdout: '' }) });
    expect(result).toEqual({ ok: false, error: expect.stringContaining('Git Bash could not start Node.js') });
  });
});

describe('test environment names on Windows', () => {
  it('passes mixed-case system variables to the child and drops parent redirects', () => {
    const systemRoot = Object.keys(process.env).find(key => key.toUpperCase() === 'SYSTEMROOT') ?? 'sYsTeMrOoT';
    vi.stubEnv(systemRoot, 'C:\\Windows');
    vi.stubEnv('Claude_Config_Dir', 'parent-claude');
    try {
      const env = sandboxEnv(homedir());
      expect(env).toMatchObject({ SYSTEMROOT: 'C:\\Windows' });
      expect(Object.keys(env).map(key => key.toUpperCase())).not.toContain('CLAUDE_CONFIG_DIR');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reads debug settings in the sandbox, not the mixed-case parent Claude directory', () => {
    const home = mkdtempSync(join(tmpdir(), TEMP_HOME_PREFIX));
    const canary = join(home, 'claude-redirect-canary');
    try {
      mkdirSync(canary);
      mkdirSync(join(home, '.claude'));
      writeFileSync(join(home, '.claude', 'settings.json'), '{"env":{"DEVFLOW_HOOK_DEBUG":"1"}}');
      vi.stubEnv('Claude_Config_Dir', canary);

      const result = spawnSync(process.execPath, managedCliArgs([requireBuiltCli(), 'debug', '--status']), {
        cwd: home, env: sandboxEnv(home), encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL',
      });

      const out = result.stdout + result.stderr;
      expect(result.error).toBeUndefined();
      expect(result.status, out).toBe(0);
      expect(out).toContain('Debug tracing: enabled');
      expect(out).not.toContain('claude-redirect-canary');
      expect(readdirSync(canary)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps one spelling of every allowed parent variable', () => {
    const parent = {
      Path: 'bin', sYsTeMrOoT: 'windows', ComSpec: 'cmd', PaThExT: '.EXE', Windir: 'windows',
      pAtH: 'duplicate', Claude_Config_Dir: 'parent-claude', claude_config_dir: 'other-claude', NODE_OPTIONS: 'parent-node',
    };
    expect(sandboxInheritedEnv(parent)).toEqual({
      PATH: 'bin', SYSTEMROOT: 'windows', COMSPEC: 'cmd', PATHEXT: '.EXE', WINDIR: 'windows',
    });
    expect(sandboxInheritedEnv({ ...parent, PATH: 'canonical' }).PATH).toBe('canonical');
  });

  it('removes mixed-case redirects and old home values from the worker env', () => {
    const parent = { Claude_Config_Dir: 'parent-claude', claude_config_dir: 'other-claude', Home: 'old', UserProfile: 'old', Path: 'bin' };
    expect(isolatedEnv(parent, 'scratch')).toEqual({ HOME: 'scratch', USERPROFILE: 'scratch', Path: 'bin' });
  });
});

describe('Claude config directory on Windows', () => {
  const cases = [
    ['/c/custom config', true],
    ['C:/custom config', true],
    ['z:\\custom config', true],
    ['/', true],
    ['A:\\', true],
    ['//host/x', false],
    ['\\\\host\\x', false],
    ['/\\host/x', false],
    ['\\/host/x', false],
    ['\\custom config', false],
    ['C:custom config', false],
    ['é:/custom config', false],
    ['1:/custom config', false],
    ['relative/path', false],
    ['', false],
  ] as const;

  it.each(cases)('uses %j only when it names a supported path (%s)', (config, accepted) => {
    const platform = process.platform;
    const env = sandboxEnv(homedir(), platform === 'darwin' ? { LC_ALL: 'en_US.UTF-8' } : {});
    const expected = accepted ? config : '/test-home/.claude';
    expect(isClaudeConfigPath(config, 'win32')).toBe(accepted);
    for (const system of ['x86_64-pc-msys', 'x86_64-pc-cygwin']) {
      expect(probeSessionStartClaudeDir(system, config, env), system).toBe(expected);
    }

    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    if (descriptor === undefined) throw new Error('Missing platform property');
    vi.stubEnv('CLAUDE_CONFIG_DIR', config);
    vi.stubEnv('HOME', '/test-home');
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      expect(getClaudeDirectory().replaceAll('\\', '/')).toBe(expected.replaceAll('\\', '/'));
    } finally {
      Object.defineProperty(process, 'platform', descriptor);
      vi.unstubAllEnvs();
    }
  });

  it.each(cases)('uses the same path rule in installed prompts for %j (%s)', (config, accepted) => {
    const env = sandboxEnv(homedir());
    const bash = process.platform === 'darwin' ? '/bin/bash' : bashFor(env.PATH);
    const command = 'case "$d" in /*) ;; *) d="$HOME/.claude" ;; esac';
    const script = installedPromptText('prompt.md', command, 'win32');
    const run = spawnSync(bash, ['-es', '--', config], {
      env, encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL',
      input: `HOME=/test-home\nd=$1\n${script}\nprintf '%s' "$d"\n`,
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe(accepted ? config : '/test-home/.claude');
  });
});

describe('Claude directory use in the session start hook', () => {
  const source = readFileSync(join(ROOT, 'src', 'assets', 'scripts', 'hooks', 'session-start-context'), 'utf-8');
  const resolver = /^_sc_resolve_claude_dir\(\) \{\r?\n[\s\S]*?^\}/m;
  const lines = source.replace(resolver, '').split(/\r?\n/).map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#') && !/^COMPACT_SECTION='[^']*'$/.test(line));
  const resolveCall = '_sc_resolve_claude_dir "${BASH_VERSINFO[5]:-}"';
  const marker = 'refused-claude-dir-7d3ce4';
  const networkPaths = [`//host/${marker}`, `\\\\host\\${marker}`, `/\\host/${marker}`, `\\/host/${marker}`];

  it.each([
    `C:${marker}`,
    `relative/${marker}`,
    ...(process.platform === 'win32' ? networkPaths : []),
  ])('uses the fallback and passes no refused path %j to a file call', config => {
    const home = mkdtempSync(join(tmpdir(), TEMP_HOME_PREFIX)).replaceAll('\\', '/');
    try {
      mkdirSync(join(home, '.devflow'));
      const startup = join(home, 'trace.bash').replaceAll('\\', '/');
      // Set the test input and PS4 before the trace starts. Bash can ignore PS4 from the env.
      writeFileSync(startup, [
        'export CLAUDE_CONFIG_DIR="$REFUSED_CONFIG"',
        'unset REFUSED_CONFIG',
        "PS4='+df-trace:${FUNCNAME[0]:-main}: '",
        'set -x',
        '',
      ].join('\n'));
      const env = sandboxEnv(home, { BASH_ENV: startup, REFUSED_CONFIG: config });
      const bash = process.platform === 'darwin' ? '/bin/bash' : bashFor(env.PATH);
      const hook = join(HOOKS_DIR, 'session-start-context').replaceAll('\\', '/');
      const run = spawnSync(bash, [hook], {
        cwd: home, env, input: JSON.stringify({ cwd: home, source: 'startup' }),
        encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL',
      });

      expect(run.error).toBeUndefined();
      expect(run.status, run.stderr.slice(-2_000)).toBe(0);
      const trace = run.stderr.split(/\r?\n/);
      const assignment = /^\++df-trace:_sc_resolve_claude_dir: local '?dir=[^'\s]+'? letters=[A-Za-z]+$/;
      const resolverInput = trace.findIndex(line => assignment.test(line) && line.includes(marker));
      expect(resolverInput, 'resolver trace must show the refused input').toBeGreaterThan(0);
      expect(trace[resolverInput - 1]).toMatch(/^\++df-trace:[^:]+: _sc_resolve_claude_dir \S+/);
      const fallback = `/${basename(home)}/.claude/CLAUDE.md`;
      const audit = trace.slice(resolverInput + 1).filter(line => /^\++df-trace:_sc_audit_no_root: /.test(line));
      expect(audit.some(line => /(?:\[|'\[') -e /.test(line) && line.replaceAll('\\', '/').includes(fallback)),
        `hook must test the fallback path:\n${audit.join('\n')}`).toBe(true);

      const caseMatch = /^\++df-trace:_sc_resolve_claude_dir: case /;
      expect(trace.filter(line => line.includes(marker) && !assignment.test(line) && !caseMatch.test(line))).toEqual([]);
      // Bash xtrace does not print redirect targets. The resolver must have no redirects or substitutions.
      expect(resolver.exec(source)?.[0]).not.toMatch(/[<>`]|\$\(/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 15_000);

  it('expands CLAUDE_CONFIG_DIR only in the resolver', () => {
    const expansion = /\$(?:\{[!#]?)?CLAUDE_CONFIG_DIR\b/;
    expect(resolver.exec(source)?.[0]).toMatch(expansion);
    expect(lines.filter(line => expansion.test(line))).toEqual([]);
  });

  it.each([
    ['Setup agent check', 'setup_agent="$_SC_CLAUDE_DIR/agents/devflow/setup.md"', 1],
    ['legacy install check', '_SC_MACHINE_REAL=$(cd -P "$_SC_CLAUDE_DIR"', 2],
    ['CLAUDE.md audit', '_SC_AUDIT_ROOTS=("$_SC_CLAUDE_DIR/CLAUDE.md")', 1],
  ] as const)('resolves the Claude directory before the %s', (_use, prefix, distance) => {
    const uses = lines.flatMap((line, index) => line.startsWith(prefix) ? [index] : []);
    expect(uses).toHaveLength(1);
    expect(lines[uses[0] - distance]).toBe(resolveCall);
  });
});

describe('skill folder names', () => {
  it('keeps the colon on macOS and Linux', () => {
    expect(skillFolderName('security', 'darwin')).toBe('devflow:security');
    expect(skillFolderName('devflow:security', 'linux')).toBe('devflow:security');
  });

  it('gives each skill a folder name that Windows allows', () => {
    for (const name of [...getAllSkillNames(), ...LEGACY_SKILL_NAMES.filter(n => n.startsWith('devflow:'))]) {
      expect(skillFolderName(name, 'win32')).not.toMatch(REFUSED_ON_WINDOWS);
    }
    expect(skillFolderName('devflow:security', 'win32')).toBe('devflow.security');
    expect(skillFolderName('git', 'win32')).toBe('devflow.git');
  });

  it.each(['win32', 'darwin'] as const)('reads the skill name back from its folder on %s', (platform) => {
    for (const name of getAllSkillNames()) expect(skillNameOfFolder(skillFolderName(name, platform), platform)).toBe(name);
    expect(skillNameOfFolder('my-skill', platform)).toBeNull();
    expect(skillNameOfFolder('devflow-notes', platform)).toBeNull();
  });
});

describe('prompt text on Windows', () => {
  /** Each Markdown file an install can copy: the sources, and the built files of every variant. */
  const shipped = ['src/assets/skills', 'src/assets/agents', 'src/assets/scripts', 'dist'].flatMap(dir =>
    readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
      .map(entry => join(entry.parentPath, entry.name)));
  const windows = (file: string, text: string, skillName?: string): string => installedPromptText(file, text, 'win32', skillName);

  it('leaves no folder path with a colon, and no line that refuses a drive letter', () => {
    expect(windows('prompt.md', 'Read skills/devflow:git/SKILL.md.')).toBe('Read skills/devflow.git/SKILL.md.');
    expect(shipped.filter(file => readFileSync(file, 'utf-8').includes('skills/devflow:')).length).toBeGreaterThan(10);
    for (const file of shipped) {
      const text = windows(file, readFileSync(file, 'utf-8'));
      expect(text, file).not.toContain('skills/devflow:');
      if (text.includes('CLAUDE_CONFIG_DIR:-')) expect(text, file).not.toMatch(/case "\$d" in \/\*\) /);
    }
  });

  it('compares the current folder in the spelling of git', () => {
    const tested = shipped.filter(file => /\$PWD"? = /.test(readFileSync(file, 'utf-8')));
    expect(tested.length).toBeGreaterThan(10);
    for (const file of tested) {
      const text = windows(file, readFileSync(file, 'utf-8'));
      expect(text, file).toMatch(/\$\(pwd -W\)"? = ["']/);
      expect(text, file).not.toMatch(/\$PWD"? = /);
    }
  });

  it('asks jq for plain line ends, and leaves the jq of gh alone', () => {
    expect(windows('a.md', "x | jq -r '.a'; jq --arg a b; gh api x --jq '.b'")).toBe("x | jq -b -r '.a'; jq -b --arg a b; gh api x --jq '.b'");
  });

  it('needs no change in the generated references, which an install copies as they are', () => {
    for (const file of shipped.filter(f => /dist[\\/](?:.*[\\/])?skills[\\/]/.test(f))) {
      const source = readFileSync(file, 'utf-8');
      expect(windows(file, source), file).toBe(source);
    }
  });

  it('gives each SKILL.md its full name, and changes no agent name', () => {
    const skills = join(ROOT, 'src', 'assets', 'skills');
    for (const folder of readdirSync(skills)) {
      const text = windows('SKILL.md', readFileSync(join(skills, folder, 'SKILL.md'), 'utf-8'), folder);
      expect(text).toMatch(new RegExp(`^---\\r?\\nname: devflow:${folder}\\r?\\n`));
    }
    expect(windows('code.md', '---\nname: Code\n---\n')).toBe('---\nname: Code\n---\n');
  });

  it.each([
    ['---\ndescription: x\nname: "old"\n---\n', '---\ndescription: x\nname: devflow:git\n---\n'],
    ['\uFEFF---\r\nname: devflow:testing\r\n---\r\n', '\uFEFF---\r\nname: devflow:git\r\n---\r\n'],
    ['---\ndescription: x\n---\nname: old\n', '---\nname: devflow:git\ndescription: x\n---\nname: old\n'],
    ['Skill body\n', '---\nname: devflow:git\n---\nSkill body\n'],
  ])('uses the registry name for %j', (source, wanted) => {
    expect(windows('SKILL.md', source, 'git')).toBe(wanted);
    expect(windows('SKILL.md', wanted, 'git')).toBe(wanted);
    expect(installedPromptText('SKILL.md', source, 'linux', 'git')).toBe(source);
  });

  it.each([
    ['not UTF-8', Buffer.from([0xff, 0x0a])],
    ['larger than 1 MiB', Buffer.alloc(1024 * 1024 + 1, 0x61)],
  ] as const)('copies a skill that is %s without changes and warns', async (reason, bytes) => {
    const dir = mkdtempSync(join(tmpdir(), 'devflow-prompt-'));
    try {
      const source = join(dir, 'SKILL.md');
      const target = join(dir, 'copy.md');
      const warn = vi.fn();
      writeFileSync(source, bytes);

      await copyPromptFile(source, target, 'win32', { skillName: 'git', warn });

      expect(readFileSync(target).equals(bytes)).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(reason));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fills framework text in a Windows prompt larger than 1 MiB', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'devflow-prompt-'));
    try {
      const source = join(dir, 'SKILL.md');
      const target = join(dir, 'copy.md');
      writeFileSync(source, '{{framework}}' + 'x'.repeat(1024 * 1024));

      await copyPromptFile(source, target, 'win32', {
        skillName: 'compliance', compose: text => text.replace('{{framework}}', 'Framework text'),
      });

      const installed = readFileSync(target, 'utf-8');
      expect(installed.startsWith('---\nname: devflow:compliance\n---\nFramework text')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('changes nothing the second time, and nothing on macOS or Linux', () => {
    for (const file of shipped) {
      const source = readFileSync(file, 'utf-8');
      const once = windows(file, source);
      expect(windows(file, once)).toBe(once);
      expect(installedPromptText(file, source, 'darwin')).toBe(source);
    }
  });
});

describe('limits on Windows (D-WINDOWS-LIMITS)', () => {
  it.each(['routing', 'memory', 'knowledge'] as const)('%s says so in one line on Windows, and has no limit on macOS and Linux', part => {
    expect(limitHere(part, 'win32')).toMatch(/^[^\n]+ does not work on Windows\. [^\n]+ stays off\.$/);
    expect(limitHere(part, 'darwin')).toBeNull();
    expect(limitHere(part, 'linux')).toBeNull();
  });
});

describe('script commands on Windows', () => {
  const devflowDir = 'C:\\Users\\Ada Lovelace\\.devflow';
  const command = scriptCommand(`${devflowDir}\\scripts\\hooks\\run-hook`, 'preamble', 'win32');

  it('runs the script with bash, with slashes and in quotes', () => {
    expect(command).toBe('bash "C:/Users/Ada Lovelace/.devflow/scripts/hooks/run-hook" preamble');
    expect(scriptCommand('C:\\a$b\\hud.sh', '', 'win32')).toBe('bash "C:/a\\$b/hud.sh"');
  });

  it('does not change the command on macOS and Linux', () => {
    expect(scriptCommand('/home/ada/.devflow/scripts/hud.sh', '', 'linux')).toBe('/home/ada/.devflow/scripts/hud.sh');
  });

  it('replaces Devflow hooks and the status line when init uses a new home', () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    try {
      const current = getDevFlowDirectory();
      const configure = (json: string, dir: string) => addHudStatusLine(addCaptureHooks(removeCaptureHooks(json), dir), dir);
      const result: Settings = JSON.parse(configure(configure('{}', 'D:/Old Home/.devflow'), current));
      const fresh: Settings = JSON.parse(configure('{}', current));
      expect.soft(result.hooks).toEqual(fresh.hooks);
      expect(result.statusLine).toEqual(fresh.statusLine);
    } finally {
      platform.mockRestore();
    }
  });

  it.each([
    [devflowDir, true],
    ['D:/tools/.devflow', true],
    ['D:/tools', false],
    ['tools/.devflow', false],
    [`${devflowDir}-old`, false],
    ['D:/TOOLS/.DEVFLOW', true, 'ScRiPtS'],
    ['C:/Custom Devflow', true, 'scripts', 'C:/Custom Devflow'],
    ['D:/tools/../.devflow', false],
    [`${devflowDir}/team`, false],
    [`${devflowDir}/team/.devflow`, false],
  ] as const)('matches hooks and the status line by their script path (%s)', (folder, owned, scripts = 'scripts', root = devflowDir) => {
    const hook = scriptCommand(`${folder}/${scripts}/hooks/run-hook`, 'preamble', 'win32');
    const owns = devflowHookOwner(['preamble'], [], 'win32', root);
    expect.soft(owns({ type: 'command', command: hook })).toBe(owned);
    const settings = JSON.stringify({ statusLine: { type: 'command', command:
      scriptCommand(`${folder}/${scripts}/hud.sh`, '', 'win32') } });
    expect(removeHudStatusLine(settings, 'win32', root) === settings).toBe(!owned);
  });

  it.each([devflowDir, 'D:/tools/.devflow'])('keeps commands with different arguments (%s)', folder => {
    const owns = devflowHookOwner(['preamble'], [], 'win32', devflowDir);
    const hook = scriptCommand(`${folder}/scripts/hooks/run-hook`, 'preamble extra', 'win32');
    expect.soft(owns({ type: 'command', command: hook })).toBe(false);
    const settings = JSON.stringify({ statusLine: { command: scriptCommand(`${folder}/scripts/hud.sh`, 'extra', 'win32') } });
    expect(removeHudStatusLine(settings, 'win32', devflowDir)).toBe(settings);
  });

  it('keeps commands with a shell variable in the folder', () => {
    const folder = 'D:/$folder/.devflow';
    const owns = devflowHookOwner(['preamble'], [], 'win32', devflowDir);
    expect.soft(owns({ type: 'command', command: `bash "${folder}/scripts/hooks/run-hook" preamble` })).toBe(false);
    const settings = JSON.stringify({ statusLine: { command: `bash "${folder}/scripts/hud.sh"` } });
    expect(removeHudStatusLine(settings, 'win32', devflowDir)).toBe(settings);
  });

  it('does not claim a command that prints a script path', () => {
    const owns = devflowHookOwner(['preamble'], [], 'win32', devflowDir);
    expect(owns({ type: 'command', command: command.replace('bash', 'echo') })).toBe(false);
  });

  it('removes its wrapper only on Windows', () => {
    expect(normalizeScriptCommand('bash "C:/x/.devflow/scripts/hud.sh"', 'win32')).toBe('C:/x/.devflow/scripts/hud.sh');
    // On macOS and Linux, only a user writes this form.
    expect(normalizeScriptCommand('bash "/x y/.devflow/scripts/hud.sh"', 'darwin')).toBe('bash "/x y/.devflow/scripts/hud.sh"');
  });

  it('makes settings that parse, each command in the Windows form', () => {
    const template = readFileSync(join(ROOT, 'src', 'targets', 'claude-code', 'templates', 'settings.json'), 'utf-8');
    const text = substituteSettingsTemplate(template, devflowDir, 'win32');
    const settings = JSON.parse(text) as { statusLine: { command: string }; hooks: Record<string, HookMatcher[]> };
    const commands = [settings.statusLine, ...Object.values(settings.hooks).flat().flatMap(g => g.hooks)].map(h => h.command);
    expect(commands.length).toBeGreaterThan(3);
    for (const c of commands) expect(c).toMatch(/^bash "C:\/Users\/Ada Lovelace\/\.devflow\/scripts\/(?:hud\.sh"|hooks\/run-hook" [a-z-]+)$/);
    for (const [event, groups] of Object.entries(settings.hooks)) {
      for (const group of groups) for (const hook of group.hooks) {
        const marker = hook.command.slice(hook.command.lastIndexOf(' ') + 1);
        const owns = devflowHookOwner([marker], [], 'win32', devflowDir);
        expect(ensureHook(settings, event, owns, group), hook.command).toBe(false);
      }
    }
    expect(JSON.parse(removeHudStatusLine(text, 'win32', devflowDir))).not.toHaveProperty('statusLine');
  });
});
