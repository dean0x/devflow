import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { applyDesignChange, readDesignStatus } from '../src/cli/commands/design.js';
import { testBackups } from './helpers.js';

const VERSION = '3.21.2';
const HOSTS = [
  ['agents', 'evaluate'],
  ['commands', 'implement'],
] as const;
let home: string;
let claudeDir: string;
let devflowDir: string;
let packageRoot: string;
const manifestFile = (): string => path.join(devflowDir, 'manifest.json');
const packageFile = (): string => path.join(packageRoot, 'package.json');
const installed = (kind: string, host: string): string => path.join(claudeDir, kind, 'devflow', `${host}.md`);

async function write(file: string, data: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, data);
}

async function seedManifest(design: unknown, record: unknown, version = VERSION): Promise<string> {
  const bytes = JSON.stringify({
    version, plugins: [], scope: 'user', installedAt: 'old', updatedAt: 'old',
    features: {
      ambient: false, memory: false, hud: false, knowledge: false, curation: true, learning: true,
      rules: false, compliance: { enabled: true, frameworks: [] }, tdd: true, design,
    },
    installedVariants: record,
  });
  await write(manifestFile(), bytes);
  return bytes;
}

async function seedPrompts(enabled: boolean): Promise<void> {
  const hosts = Object.fromEntries(HOSTS.map(([kind, host]) => [
    `${kind}/${host}`, { curation: false, compliance: false, tdd: false, design: true },
  ]));
  await write(path.join(packageRoot, 'dist', 'variant-axes.json'), JSON.stringify({ version: 1, hosts }));
  for (const [kind, host] of HOSTS) {
    await write(path.join(packageRoot, 'dist', kind, `${host}.md`), `${host} on\n`);
    await write(path.join(packageRoot, 'dist', 'design-off', kind, `${host}.md`), `${host} off\n`);
    await write(installed(kind, host), `${host} ${enabled ? 'on' : 'off'}\n`);
  }
}

async function change(enabled: boolean): ReturnType<typeof applyDesignChange> {
  return applyDesignChange({ claudeDir, devflowDir, packageRoot, enabled, warn: () => undefined, backups: await testBackups(home) });
}

const RECORD = { curation: true, compliance: true, tdd: true };
const manifest = async (): Promise<unknown> => JSON.parse(await fs.readFile(manifestFile(), 'utf-8'));
const prompts = (): Promise<string[]> => Promise.all(HOSTS.map(([kind, host]) => fs.readFile(installed(kind, host), 'utf-8')));

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-design-cli-'));
  claudeDir = path.join(home, '.claude');
  devflowDir = path.join(home, '.devflow');
  packageRoot = path.join(home, 'package');
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

describe('readDesignStatus', () => {
  it.each([undefined, null, 'true', 'false', 1, 0, {}, false, true])('reads only boolean true as on (stored %j)', async (value) => {
    const enabled = value === true;
    const before = await seedManifest(value, RECORD);

    expect(await readDesignStatus(devflowDir)).toEqual({ ok: true, value: { enabled, record: enabled ? 'mismatch' : 'off' } });
    expect(await fs.readFile(manifestFile(), 'utf-8')).toBe(before);
  });

  it('reports an invalid record as unknown', async () => {
    await seedManifest(false, { ...RECORD, design: 'true' });
    expect(await readDesignStatus(devflowDir)).toEqual({ ok: true, value: { enabled: false, record: 'unknown' } });
  });

  it('reports a missing manifest without creating one', async () => {
    expect(await readDesignStatus(devflowDir)).toEqual({ ok: false, error: 'not-installed' });
    await expect(fs.stat(manifestFile())).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('applyDesignChange', () => {
  it('refuses on a machine without devflow and writes nothing', async () => {
    await fs.mkdir(claudeDir);

    expect(await change(false)).toEqual({
      ok: false,
      error: ['Devflow is not installed on this machine. Run `devflow init` first.'],
    });
    expect(await fs.readdir(home, { recursive: true })).toEqual(['.claude']);
  });

  it.each([true, false])('converges both prompts and the install record for design=%s', async (enabled) => {
    await write(packageFile(), JSON.stringify({ version: VERSION }));
    await seedManifest(!enabled, { ...RECORD, design: !enabled });
    await seedPrompts(!enabled);

    expect(await change(enabled)).toMatchObject({ ok: true });
    expect(await manifest()).toMatchObject({ features: { design: enabled }, installedVariants: { ...RECORD, design: enabled } });
    const variant = enabled ? 'on' : 'off';
    expect(await prompts()).toEqual([`evaluate ${variant}\n`, `implement ${variant}\n`]);
  });

  it('leaves the manifest bytes and both prompts unchanged for a settled no-op', async () => {
    await write(packageFile(), JSON.stringify({ version: VERSION }));
    const before = await seedManifest(false, { ...RECORD, design: false });
    await seedPrompts(false);

    expect(await change(false)).toEqual({ ok: true, value: null });
    expect(await fs.readFile(manifestFile(), 'utf-8')).toBe(before);
    expect(await prompts()).toEqual(['evaluate off\n', 'implement off\n']);
  });

  it.each([
    ['a version skew', '3.20.0', '3.20.0'],
    ['no package manifest', null, 'unknown version'],
  ])('refuses to converge with %s and warns that the design text can remain', async (_label, running, detail) => {
    if (running !== null) await write(packageFile(), JSON.stringify({ version: running }));
    await seedManifest(true, { ...RECORD, design: true });
    await seedPrompts(true);

    expect(await change(false)).toEqual({
      ok: false,
      error: expect.arrayContaining([
        expect.stringContaining(detail),
        expect.stringContaining('The design check text can still be installed. Run `devflow init`.'),
      ]),
    });
    expect(await manifest()).toMatchObject({ features: { design: false }, installedVariants: { design: true } });
    expect(await prompts()).toEqual(['evaluate on\n', 'implement on\n']);
  });

  it('reports an incomplete converge and preserves the last clean install record', async () => {
    await write(packageFile(), JSON.stringify({ version: VERSION }));
    await seedManifest(true, { ...RECORD, design: true });
    await write(installed('agents', 'evaluate'), 'evaluate on\n');

    expect(await change(false)).toEqual({
      ok: false,
      error: expect.arrayContaining([expect.stringContaining('The design check text can still be installed. Run `devflow init`.')]),
    });
    expect(await manifest()).toMatchObject({ features: { design: false }, installedVariants: { design: true } });
    expect(await fs.readFile(installed('agents', 'evaluate'), 'utf-8')).toBe('evaluate on\n');
  });
});
