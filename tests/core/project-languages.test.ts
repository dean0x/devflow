import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChildProcess, execFile, execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DEVFLOW_PLUGINS, partitionSelectablePlugins } from '../../src/core/plugins.js';
import { detectLanguagePlugins } from '../../src/core/project-languages.js';

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});

const { language } = partitionSelectablePlugins(DEVFLOW_PLUGINS);
const go = language.filter(plugin => plugin.name === 'devflow-go');
const TEST_TIMEOUT_MS = 15_000;
let root: string;

function git(...args: string[]): void {
  execFileSync('git', ['-C', root, ...args], { timeout: 5000, killSignal: 'SIGKILL' });
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'devflow-languages-'));
  git('init', '-q');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.mocked(execFile).mockReset();
  rmSync(root, { recursive: true, force: true });
});

function addFile(name: string): void {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), '\n');
}

function addIndexOnlyFile(name: string): void {
  addFile(name);
  git('add', '--', name);
  rmSync(path.join(root, name));
}

describe('detectLanguagePlugins', { timeout: TEST_TIMEOUT_MS }, () => {
  it.each([
    ['src/a.ts', ['devflow-typescript']],
    ['src/App.tsx', ['devflow-typescript', 'devflow-react', 'devflow-accessibility', 'devflow-ui-design']],
    ['site/main.css', ['devflow-accessibility', 'devflow-ui-design']],
    ['main.go', ['devflow-go']],
    ['src/main/java/A.java', ['devflow-java']],
    ['tool.py', ['devflow-python']],
    ['src/lib.rs', ['devflow-rust']],
    ['README.md', []],
  ])('%s gives %j', async (file, expected) => {
    addFile(file);
    expect(await detectLanguagePlugins(root, language)).toEqual(expected);
  });

  it('finds a language for every language plugin', async () => {
    ['a.ts', 'a.tsx', 'a.go', 'a.java', 'a.py', 'a.rs'].forEach(addFile);
    expect(await detectLanguagePlugins(root, language)).toEqual(language.map(plugin => plugin.name));
  });

  it('finds a file that exists only in the index', async () => {
    addIndexOnlyFile('main.go');
    expect(await detectLanguagePlugins(root, go)).toEqual(['devflow-go']);
  });

  it.each(['GIT_LITERAL_PATHSPECS', 'GIT_NOGLOB_PATHSPECS'])('finds the same files with different shell settings (case %#)', async (setting) => {
    addFile('src/main.go');
    vi.stubEnv(setting, '1');
    expect(await detectLanguagePlugins(root, go)).toEqual(['devflow-go']);
  });

  it.each(['GIT_DIR', 'GIT_INDEX_FILE'])('lists the project files with different shell settings (case %#)', async (setting) => {
    addIndexOnlyFile('main.go');
    vi.stubEnv(setting, path.join(root, 'different-git-path'));
    expect(await detectLanguagePlugins(root, go)).toEqual(['devflow-go']);
  });

  it('uses its own Git settings for the file scan', async () => {
    addIndexOnlyFile('main.go');
    const trace = path.join(root, 'git-trace');
    vi.stubEnv('GIT_TRACE2_EVENT', trace);
    vi.stubEnv('GIT_TRACE2_CONFIG_PARAMS', 'core.fsmonitor');

    expect(await detectLanguagePlugins(root, go)).toEqual(['devflow-go']);
    const settings = /"scope":"command","param":"core\.fsmonitor","value":"false"/;
    expect(settings.test(readFileSync(trace, 'utf-8'))).toBe(true);
  });

  it('gives none within its time limit even if the file scan never answers', async () => {
    vi.useFakeTimers();
    const child = new ChildProcess();
    const kill = vi.spyOn(child, 'kill').mockReturnValue(true);
    vi.mocked(execFile).mockReturnValue(child);

    const scan = detectLanguagePlugins(root, go);
    await vi.waitFor(() => expect(execFile).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(6000);

    expect(await Promise.race([scan, Promise.resolve(null)])).toEqual([]);
    expect(kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('does not count an ignored file', async () => {
    writeFileSync(path.join(root, '.gitignore'), 'vendor/\n');
    addFile('vendor/lib.py');
    expect(await detectLanguagePlugins(root, language)).toEqual([]);
  });

  it('still answers when the listing is longer than the read limit', async () => {
    const long = 'n'.repeat(200);
    for (let i = 0; i < 400; i++) addFile(`${long}${i}.go`);
    expect(await detectLanguagePlugins(root, language)).toEqual(['devflow-go']);
  });

  it('still answers when the time limit cuts the listing after a match', async () => {
    const child = new ChildProcess();
    vi.mocked(execFile).mockImplementation(((...call: unknown[]) => {
      const done = call.at(-1) as (error: Error, stdout: string) => void;
      const error = Object.assign(new Error('stopped'), { killed: true, signal: 'SIGKILL', code: null });
      queueMicrotask(() => done(error, 'main.go\0'));
      return child;
    }) as unknown as typeof execFile);
    expect(await detectLanguagePlugins(root, go)).toEqual(['devflow-go']);
  });

  it('gives none for a folder that git can not list', async () => {
    rmSync(path.join(root, '.git'), { recursive: true, force: true });
    addFile('main.go');
    expect(await detectLanguagePlugins(root, language)).toEqual([]);
  });
});
