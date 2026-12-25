import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { realpathSync, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import * as p from '@clack/prompts';
import { ALL_SWITCHES_ON } from '../../src/core/curation-variants.js';
import { DEVFLOW_PLUGINS, buildScopedSkillsMap } from '../../src/core/plugins.js';
import * as claudePaths from '../../src/targets/claude-code/claude-paths.js';
import { installViaFileCopy, type Spinner } from '../../src/targets/claude-code/installer.js';
import { initCommand } from '../../src/cli/commands/init.js';
import { testBackups } from '../helpers.js';
import { systemManagedSettingsAtRisk } from '../helpers/managed-settings.js';
import { assertTempHome } from '../setup/home-isolation.js';

vi.mock('node:module', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:module')>();
  return { ...original, createRequire: vi.fn(original.createRequire) };
});

const noopSpinner: Spinner = { start() {}, stop() {}, message() {} };
const CODEX_PATH_WARNING = 'The HUD cannot use the saved Codex usage tool path. ' +
  'Reinstall devflow-kit with umask 022 or in a trusted location. Run devflow init again.';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-tokenmeter-install-'));
});

afterEach(async () => {
  vi.mocked(createRequire).mockReset();
  await fs.rm(root, { recursive: true, force: true });
});

const exists = (file: string): Promise<boolean> => fs.access(file).then(() => true, () => false);

function expectedCodexBin(): string {
  const manifest = createRequire(import.meta.url).resolve('@dean0x/tokenmeter/package.json');
  return realpathSync(path.join(path.dirname(manifest), 'bin', 'tokenmeter.js'));
}

describe('installViaFileCopy saves the Codex usage tool path', () => {
  let claudeDir: string;
  let devflowDir: string;
  let warnings: string[];
  beforeEach(async () => {
    claudeDir = path.join(root, 'claude');
    devflowDir = path.join(root, 'devflow');
    await fs.mkdir(claudeDir, { recursive: true });
    await fs.mkdir(devflowDir, { recursive: true });
    warnings = [];
  });

  async function install(): Promise<void> {
    await installViaFileCopy({
      switches: ALL_SWITCHES_ON,
      plugins: DEVFLOW_PLUGINS,
      claudeDir,
      devflowDir,
      skillsMap: buildScopedSkillsMap(DEVFLOW_PLUGINS),
      agentsMap: new Map(),
      isPartialInstall: false,
      spinner: noopSpinner,
      warn: (msg) => { warnings.push(msg); },
      backups: await testBackups(root, { claudeDir, devflowDir }),
    });
  }

  it('a full install saves the Codex usage bin path with mode 0600', async () => {
    const state = path.join(devflowDir, 'tokenmeter.json');

    await install();

    await expect(fs.readFile(state, 'utf8').then((text): unknown => JSON.parse(text)))
      .resolves.toEqual({ version: 1, binPath: expectedCodexBin() });
    expect((await fs.stat(state)).mode & 0o777).toBe(0o600);
  });

  it('warns when it cannot save the Codex usage tool path and completes the install', async () => {
    await fs.mkdir(path.join(devflowDir, 'tokenmeter.json'));

    await install();

    expect(warnings).toEqual(['Could not save the Codex usage tool path. Run devflow init again.']);
    expect(await exists(path.join(devflowDir, 'scripts', 'hud.sh'))).toBe(true);
  });
});


async function makeCodexPackage(mode: number): Promise<string> {
  const fixture = await fs.realpath(root);
  const pkg = path.join(fixture, 'node_modules', '@dean0x/tokenmeter');
  const entry = 'bin/tokenmeter.js';
  await fs.mkdir(path.join(pkg, 'bin'), { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(pkg, 'dist'), { mode: 0o700 });
  await fs.writeFile(path.join(pkg, entry), '', { mode: 0o600 });
  await fs.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ bin: { tokenmeter: entry } }));
  await fs.chmod(pkg, mode);
  const actual = await vi.importActual<typeof import('node:module')>('node:module');
  const fixtureRequire = actual.createRequire(path.join(fixture, 'package.json'));
  vi.mocked(createRequire).mockImplementation(from =>
    String(from).endsWith('/tokenmeter-bin.ts') ? fixtureRequire : actual.createRequire(from));
  return path.join(pkg, entry);
}

async function expectQuotaReaderReplacement(
  args: string[],
  expectedBin = expectedCodexBin(),
): Promise<void> {
  const cwd = process.cwd();
  const savedOptions = initCommand.options.map(option => {
    const key = option.attributeName();
    const value: unknown = initCommand.getOptionValue(key);
    return { key, value, source: initCommand.getOptionValueSource(key) };
  });
  const devflowDir = path.join(root, '.devflow');
  const state = path.join(devflowDir, 'tokenmeter.json');
  assertTempHome(root);
  const hudDir = path.join(devflowDir, 'scripts', 'hud');
  const retiredReader = path.join(hudDir, 'codex-usage.js');
  await fs.mkdir(hudDir, { recursive: true });
  await fs.writeFile(retiredReader, '');
  await fs.mkdir(path.join(root, '.claude'));
  await fs.writeFile(state, '{"version":1,"binPath":"stale"}');
  vi.stubEnv('HOME', root);
  vi.stubEnv('USERPROFILE', root);
  process.chdir(root);
  const exit = vi.spyOn(process, 'exit').mockImplementation(code => {
    throw new Error(`init exited with code ${code}`);
  });
  try {
    await initCommand.parseAsync(args, { from: 'user' });

    await expect(fs.lstat(retiredReader)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.readFile(state, 'utf8').then((text): unknown => JSON.parse(text)))
      .resolves.toEqual({ version: 1, binPath: expectedBin });
  } finally {
    exit.mockRestore();
    process.chdir(cwd);
    vi.unstubAllEnvs();
    for (const { key, value, source } of savedOptions) {
      if (source === undefined) initCommand.setOptionValue(key, value);
      else initCommand.setOptionValueWithSource(key, value, source);
    }
  }
}

it('init --hud-only replaces the old quota reader with the saved tool path', () =>
  expectQuotaReaderReplacement(['--hud-only']),
);

it.skipIf(systemManagedSettingsAtRisk()).each([
  { name: 'trusted', mode: 0o755, expectedWarnings: [] },
  { name: 'group-writable', mode: 0o775, expectedWarnings: [CODEX_PATH_WARNING] },
])('full init completes and reports Codex usage for a $name package', async ({ mode, expectedWarnings }) => {
  const binPath = await makeCodexPackage(mode);
  const managedPath = path.join(root, 'managed-settings.json');
  await fs.writeFile(managedPath, JSON.stringify({ permissions: { deny: ['Bash(sudo *)'] } }));
  const managedPathSpy = vi.spyOn(claudePaths, 'getManagedSettingsPath').mockReturnValue(managedPath);
  const warnings: string[] = [];
  const warn = vi.spyOn(p.log, 'warn').mockImplementation((message) => {
    warnings.push(message);
  });
  try {
    await expectQuotaReaderReplacement(['--recommended', '--security', 'none', '--no-proxy'], binPath);
  } finally {
    warn.mockRestore();
    managedPathSpy.mockRestore();
  }

  expect(warnings.filter(message => message.includes('Codex usage'))).toEqual(expectedWarnings);
  expect((await fs.stat(path.dirname(path.dirname(binPath)))).mode & 0o777).toBe(mode);
  await expect(fs.lstat(managedPath)).rejects.toMatchObject({ code: 'ENOENT' });
});
