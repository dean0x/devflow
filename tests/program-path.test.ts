import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { hasJqOnWindows } from '../src/cli/commands/init.js';
import { useSystemProgramPath } from '../src/core/windows-limits.js';
import { ROOT, sandboxEnv } from './helpers.js';

const scripts = join(ROOT, 'src', 'assets', 'scripts');
const helper = join(scripts, 'lib', 'program-path.cjs');
const require = createRequire(import.meta.url);
const name = 'NoDefaultCurrentDirectoryInExePath';

it.each(['darwin', 'linux'] as const)('keeps the program path as it is on %s', platform => {
  const env = { PATH: 'example', [name]: '0' };
  const scriptEnv = { ...env };
  const module = existsSync(helper) ? require(helper) as { useSystemProgramPath: typeof useSystemProgramPath } : undefined;

  expect(module?.useSystemProgramPath).toBeTypeOf('function');
  module?.useSystemProgramPath(platform, scriptEnv);
  useSystemProgramPath(platform, env);

  expect(env).toEqual({ PATH: 'example', [name]: '0' });
  expect(scriptEnv).toEqual(env);
});

it.each([
  ['.;tools;C:bin;\\bin', false],
  ['.;"C:\\Program Files\\jq"', true],
] as const)('checks the Windows path for jq in %s', async (searchPath, available) => {
  const isFile = async (file: string) => file === 'C:\\Program Files\\jq\\jq.exe' || !available;

  await expect(hasJqOnWindows(searchPath, isFile)).resolves.toBe(available);
});

it.each([
  ['current', '1'],
  ['absent', '0'],
  ['older', '0'],
])('runs the hook with the %s program path helper', (version, value) => {
  const home = mkdtempSync(join(tmpdir(), 'df-program-path-'));
  try {
    const hooks = join(home, 'hooks');
    const script = join(hooks, 'json-helper.cjs');
    const lib = join(home, 'lib');
    mkdirSync(hooks);
    mkdirSync(lib);
    copyFileSync(join(scripts, 'hooks', 'json-helper.cjs'), script);
    if (version === 'current' && existsSync(helper)) copyFileSync(helper, join(lib, 'program-path.cjs'));
    if (version === 'older') writeFileSync(join(lib, 'program-path.cjs'), 'module.exports = {};');
    const preload = `data:text/javascript,${encodeURIComponent(`
      Object.defineProperty(process, 'platform', { value: 'win32' });
      process.on('exit', () => process.stdout.write(process.env.${name}));
    `)}`;

    const result = spawnSync(process.execPath, ['--import', preload, script, 'get-field', 'item'], {
      cwd: home, env: sandboxEnv(home, { [name]: '0' }), input: '{"item":"ok"}', encoding: 'utf8', timeout: 10_000,
    });

    expect(result.status, result.error?.message ?? result.stderr).toBe(0);
    expect(result.stdout).toMatch(new RegExp(`^ok\\r?\\n${value}$`));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
