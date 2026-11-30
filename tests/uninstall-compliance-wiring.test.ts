/**
 * The rewrite after a selective uninstall passes the machine's prompt switches to the installer.
 * A staged package without a variant manifest permits a rewrite only when all four axes are on.
 * Each test supplies temporary install directories. The staged package requires a build.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as p from '@clack/prompts';
import { refreshRetainedCommandsAndAgents } from '../src/cli/commands/uninstall.js';
import { VARIANT_MANIFEST_REL_PATH } from '../src/core/curation-variants.js';
import { DEVFLOW_PLUGINS } from '../src/core/plugins.js';
import { makeManifest } from './helpers.js';
import { stagePackage, type StagedPackage } from './helpers/staged-package.js';

/** The package root the installer reads from; the real root while unset. */
const packageRoot = vi.hoisted(() => ({ override: undefined as string | undefined }));

vi.mock('../src/core/paths.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/paths.js')>();
  return { ...actual, getPackageRoot: () => packageRoot.override ?? actual.getPackageRoot() };
});

/** The agent file an older release left, which starts the rewrite. */
const RETIRED_AGENT = 'code-fix';
/** Text that no compiled command equals, so a rewrite is visible on disk. */
const OLD_COMMAND_TEXT = '# command text from the older release\n';

/** One staged copy of the build is a few seconds of file copying. */
const STAGING_TIMEOUT_MS = 60_000;

let staged: StagedPackage;

beforeAll(async () => {
  staged = await stagePackage({ withVariantManifest: false });
  packageRoot.override = staged.root;
}, STAGING_TIMEOUT_MS);

afterAll(async () => {
  packageRoot.override = undefined;
  await staged.remove();
});

describe('the rewrite after a selective uninstall passes the machine prompt switches', () => {
  let home: string;
  let warn: ReturnType<typeof vi.spyOn>;
  let info: ReturnType<typeof vi.spyOn>;

  const claudeDir = (): string => path.join(home, '.claude');
  const devflowDir = (): string => path.join(home, '.devflow');
  const commandFile = (): string => path.join(claudeDir(), 'commands', 'devflow', 'implement.md');
  const agentsDir = (): string => path.join(claudeDir(), 'agents', 'devflow');
  const lines = (spy: { mock: { calls: readonly (readonly unknown[])[] } }): string[] => spy.mock.calls.map(call => String(call[0]));

  beforeEach(async () => {
    home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-uninstall-compliance-')));
    warn = vi.spyOn(p.log, 'warn').mockImplementation(() => undefined);
    info = vi.spyOn(p.log, 'info').mockImplementation(() => undefined);
    await fs.mkdir(path.dirname(commandFile()), { recursive: true });
    await fs.writeFile(commandFile(), OLD_COMMAND_TEXT, 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });

  async function writeManifest({ complianceOn, designOn }: { complianceOn: boolean; designOn: boolean }): Promise<void> {
    const manifest = makeManifest({ plugins: ['devflow-implement'] });
    await fs.mkdir(devflowDir(), { recursive: true });
    await fs.writeFile(path.join(devflowDir(), 'manifest.json'), JSON.stringify({
      ...manifest,
      features: {
        ...manifest.features,
        curation: true,
        compliance: { enabled: complianceOn, frameworks: complianceOn ? ['gdpr'] : [] },
        tdd: true,
        design: designOn,
      },
    }), 'utf-8');
  }

  function refresh(): Promise<void> {
    const retained = DEVFLOW_PLUGINS.filter(plugin => plugin.name === 'devflow-implement');
    expect(retained, 'the registry holds devflow-implement once').toHaveLength(1);
    return refreshRetainedCommandsAndAgents({
      claudeDir: claudeDir(),
      devflowDir: devflowDir(),
      retained,
      retiredAgents: [RETIRED_AGENT],
    });
  }

  it.each([
    { off: 'compliance', complianceOn: false, designOn: true },
    { off: 'design', complianceOn: true, designOn: false },
  ])('refuses a rewrite with $off off and no variant manifest', async ({ complianceOn, designOn }) => {
    await writeManifest({ complianceOn, designOn });

    await refresh();

    expect(await fs.readFile(commandFile(), 'utf-8'), 'the command is as it was').toBe(OLD_COMMAND_TEXT);
    await expect(fs.stat(agentsDir()), 'no agent was written').rejects.toMatchObject({ code: 'ENOENT' });
    expect(lines(info).filter(line => line.includes('wrote the current commands')), 'no success note').toEqual([]);
    const warned = lines(warn).filter(line => line.includes(RETIRED_AGENT));
    expect(warned, 'one warning names the removed agent file').toHaveLength(1);
    expect(warned[0], 'the warning names the missing manifest').toContain(VARIANT_MANIFEST_REL_PATH);
  });

  it('rewrites the commands and agents with all four axes on and no variant manifest', async () => {
    await writeManifest({ complianceOn: true, designOn: true });

    await refresh();

    expect(await fs.readFile(commandFile(), 'utf-8'), 'the rewrite includes the design check').toContain('UI design attached');
    expect((await fs.readdir(agentsDir())).length, 'the agents were written').toBeGreaterThan(0);
    expect(lines(info).filter(line => line.includes('wrote the current commands and agents')), 'the note').toHaveLength(1);
    expect(lines(warn)).toEqual([]);
  });
});
