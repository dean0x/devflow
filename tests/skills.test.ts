import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawnSync } from 'child_process';
import { existsSync } from 'fs';
import { hasShadow } from '../src/cli/commands/skills.js';
import { skillOwners } from '../src/core/plugins.js';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from './helpers.js';

describe('hasShadow', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns false when no shadow exists', async () => {
    const result = await hasShadow('software-design', tmpDir);
    expect(result).toBe(false);
  });

  it('returns true when shadow directory exists', async () => {
    await fs.mkdir(path.join(tmpDir, 'skills', 'software-design'), { recursive: true });
    const result = await hasShadow('software-design', tmpDir);
    expect(result).toBe(true);
  });

  it('returns false when shadow is a file not a directory', async () => {
    await fs.mkdir(path.join(tmpDir, 'skills'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'skills', 'software-design'), 'not a dir');
    const result = await hasShadow('software-design', tmpDir);
    expect(result).toBe(false);
  });
});


// ---------------------------------------------------------------------------
// `devflow skills list` must answer "which plugin do I select to keep this?"
// ---------------------------------------------------------------------------

const SUBPROCESS_TIMEOUT_MS = 60_000;

describe('devflow skills CLI, end to end under a scratch HOME', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  let cli: string;
  let tmpHome: string;
  let preload: string | undefined;

  const runSkills = (...args: string[]) =>
    spawnSync(process.execPath, managedCliArgs([
      ...(preload === undefined ? [] : ['--require', preload]), cli, 'skills', ...args,
    ]), {
      encoding: 'utf-8',
      timeout: SUBPROCESS_TIMEOUT_MS,
      cwd: tmpHome,
      env: sandboxEnv(tmpHome),
    });

  beforeEach(async () => {
    cli = requireBuiltCli();
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-skills-cli-'));
    preload = undefined;
  });

  afterEach(async () => {
    await fs.rm(tmpHome, { recursive: true, force: true });
  });

  it('list names every declaring plugin, never a single first-wins owner', () => {
    const { stdout, status } = runSkills('list');
    expect(status).toBe(0);

    // worktree-support is declared by several plugins; the row must name them
    // all, because any one of them would install it.
    const owners = skillOwners('worktree-support');
    expect(owners.length, 'the fixture must be a genuinely multi-owner skill').toBeGreaterThan(1);
    const row = stdout.split('\n').find(line => line.includes('worktree-support'));
    expect(row, 'worktree-support must appear in the list').toBeDefined();
    for (const owner of owners) {
      expect(row, `the row must name ${owner}`).toContain(owner);
    }
  });

  it('list distinguishes installed from merely available', () => {
    const { stdout } = runSkills('list');
    // Nothing is installed under a fresh HOME, so every row must say so rather
    // than implying the skill is present.
    expect(stdout).toContain('not installed — provided by:');
    expect(stdout).toContain('0 installed');
  });

  it('shadowing a skill outside the selection succeeds and warns it is dormant', () => {
    const { stdout, stderr, status } = runSkills('shadow', 'rust');
    const output = stdout + stderr;
    expect(status, `devflow skills shadow rust failed:\n${output}`).toBe(0);
    expect(output).toContain('Shadowed');
    expect(output).toContain('is inactive');
    expect(output, 'the warning must name the plugin that would activate it').toContain('devflow-rust');
    expect(existsSync(path.join(tmpHome, '.devflow', 'skills', 'rust', 'SKILL.md'))).toBe(true);
  });

  it('an unknown skill is still refused', () => {
    const { status, stdout, stderr } = runSkills('shadow', 'no-such-skill');
    expect(status).toBe(1);
    expect(stdout + stderr).toContain('Unknown skill');
  });

  describe('unshadow', () => {
    const root = () => path.join(tmpHome, '.devflow', 'skills');
    const skillFile = (name: string) => path.join(root(), name, 'SKILL.md');

    async function seedShadow(name: string): Promise<void> {
      await fs.mkdir(path.join(root(), name), { recursive: true });
      await fs.writeFile(skillFile(name), name);
    }

    it.each(['', 'devflow:', '.', '..', 'rust/.', ['devflow', 'devflow', 'rust'].join(':'), 'no-such-skill'])(
      'refuses %j and keeps every shadow', async name => {
        await seedShadow('rust');
        await seedShadow('testing');

        const { status, stdout, stderr } = runSkills('unshadow', name);

        expect(status, stdout + stderr).toBe(1);
        expect(stdout + stderr).toContain('npx devflow-kit skills list');
        expect(await fs.readFile(skillFile('rust'), 'utf-8')).toBe('rust');
        expect(await fs.readFile(skillFile('testing'), 'utf-8')).toBe('testing');
      },
    );

    it('escapes control characters in the printed name', () => {
      const name = 'bad\nname\u001b[31m\u009b';
      const { status, stdout, stderr } = runSkills('unshadow', name);
      const output = stdout + stderr;
      expect(status, output).toBe(1);
      expect(output).toContain('bad\\x0aname\\x1b[31m\\x9b');
      expect(output).not.toContain(name);
    });

    it.each([['devflow:rust', 'rust'], ['retired-demo-skill', 'retired-demo-skill'], ['retired-λ', 'retired-λ']])(
      'removes only the shadow requested as %j', async (name, shadow) => {
        await seedShadow(shadow);
        await seedShadow('testing');

        const { status, stdout, stderr } = runSkills('unshadow', name);

        expect(status, stdout + stderr).toBe(0);
        expect(await fs.readdir(root())).toEqual(['testing']);
        expect(await fs.readFile(skillFile('testing'), 'utf-8')).toBe('testing');
      },
    );

    it.skipIf(process.platform === 'win32')('unlinks a shadow and keeps its target files', async () => {
      await seedShadow('testing');
      await fs.symlink(path.join(root(), 'testing'), path.join(root(), 'rust'), 'dir');

      const { status, stdout, stderr } = runSkills('unshadow', 'rust');

      expect(status, stdout + stderr).toBe(0);
      expect(await fs.readdir(root())).toEqual(['testing']);
      expect(await fs.readFile(skillFile('testing'), 'utf-8')).toBe('testing');
    });

    it.skipIf(process.platform === 'win32')('unlinks a shadow whose target does not exist', async () => {
      await seedShadow('testing');
      await fs.symlink(path.join(root(), 'missing'), path.join(root(), 'retired-link'), 'dir');

      const { status, stdout, stderr } = runSkills('unshadow', 'retired-link');

      expect(status, stdout + stderr).toBe(0);
      expect(await fs.readdir(root())).toEqual(['testing']);
    });

    it('keeps the current text and exit code for a known skill without a shadow', () => {
      const { status, stdout, stderr } = runSkills('unshadow', 'devflow:rust');
      expect(status, stdout + stderr).toBe(0);
      expect(stdout + stderr).toContain('rust is not shadowed');
      expect(existsSync(root())).toBe(false);
    });

    it('leaves plain files in place and does not treat them as shadows', async () => {
      await fs.mkdir(root(), { recursive: true });
      await fs.writeFile(path.join(root(), 'retired-file'), 'keep this file');

      const { status, stdout, stderr } = runSkills('unshadow', 'retired-file');

      expect(status, stdout + stderr).toBe(1);
      expect(await fs.readFile(path.join(root(), 'retired-file'), 'utf-8')).toBe('keep this file');
    });

    async function simulateShadowScan(afterMatch: boolean): Promise<void> {
      preload = path.join(tmpHome, 'shadow-scan.cjs');
      await fs.writeFile(preload, `
const fs = require('node:fs').promises;
const root = ${JSON.stringify(root())};
const list = fs.readdir;
const open = fs.opendir;
fs.readdir = async (dir, ...args) => {
  if (dir === root && ${afterMatch}) throw Object.assign(new Error('later read failed'), { code: 'EIO' });
  return list(dir, ...args);
};
fs.opendir = async (dir, ...args) => {
  const handle = await open(dir, ...args);
  if (dir !== root) return handle;
  const entry = await handle.read();
  let reads = 0;
  handle.read = async () => {
    if (++reads > ${afterMatch ? 1 : 10_001}) throw new Error('Read beyond the expected entry');
    return entry;
  };
  return handle;
};`);
    }

    it('reports an error if the shadow lookup exceeds 10,000 entries', async () => {
      await seedShadow('testing');
      await simulateShadowScan(false);

      const { status, stdout, stderr } = runSkills('unshadow', 'rust');
      const output = stdout + stderr;

      expect(status, output).toBe(1);
      expect(output).toContain(`${root()} (shadow-entry-limit)`);
      expect(await fs.readFile(skillFile('testing'), 'utf-8')).toBe('testing');
    });

    it('stops the scan after the first exact match', async () => {
      await seedShadow('rust');
      await simulateShadowScan(true);

      const { status, stdout, stderr } = runSkills('unshadow', 'rust');

      expect(status, stdout + stderr).toBe(0);
      expect(existsSync(skillFile('rust'))).toBe(false);
    });

    it('reports the path and code if the shadow root is not a directory', async () => {
      await fs.mkdir(path.dirname(root()), { recursive: true });
      await fs.writeFile(root(), 'keep this file');

      const { status, stdout, stderr } = runSkills('unshadow', 'rust');
      const output = stdout + stderr;

      expect(status, output).toBe(1);
      expect(output).toContain(root());
      expect(output).toContain('ENOTDIR');
      expect(await fs.readFile(root(), 'utf-8')).toBe('keep this file');
    });
  });
});

// ---------------------------------------------------------------------------
// TP-44 (AC-38): shadowing compliance, then `compliance --set`, stamps the
// installed SKILL.md with the new frameworks (D-COMPLIANCE-SHADOW-SOURCE).
// ---------------------------------------------------------------------------

describe('TP-44 (AC-38): a shadowed compliance skill follows a later compliance --set', () => {
  let cli: string;
  let tmpHome: string;

  const run = (...args: string[]) =>
    spawnSync('node', managedCliArgs([cli, ...args]), {
      encoding: 'utf-8',
      timeout: 60000,
      // A scratch HOME bound into the command, and a cwd outside any repository,
      // so `init` touches neither the developer's home nor a checkout.
      cwd: tmpHome,
      env: sandboxEnv(tmpHome),
    });

  const installedSkill = () =>
    fs.readFile(path.join(tmpHome, '.claude', 'skills', 'devflow:compliance', 'SKILL.md'), 'utf-8');

  beforeEach(async () => {
    cli = requireBuiltCli();
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-skills-tp44-'));
    await fs.mkdir(path.join(tmpHome, '.claude'), { recursive: true });
    expect(run('init', '--recommended').status).toBe(0);
    expect(run('compliance', '--set', 'gdpr').status).toBe(0);
  });

  afterEach(async () => {
    await fs.rm(tmpHome, { recursive: true, force: true });
  });

  it('the shadow is seeded unstamped, and --set hipaa re-stamps the installed skill', async () => {
    expect(await installedSkill()).toContain('**Machine frameworks: GDPR.**');

    const shadow = run('skills', 'shadow', 'compliance');
    expect(shadow.status, `skills shadow compliance failed:\n${shadow.stdout}${shadow.stderr}`).toBe(0);
    const seeded = await fs.readFile(path.join(tmpHome, '.devflow', 'skills', 'compliance', 'SKILL.md'), 'utf-8');
    expect(seeded, 'the shadow must keep the composition tokens').toContain('${DEVFLOW_COMPLIANCE_ACTIVE}');

    expect(run('compliance', '--set', 'hipaa').status).toBe(0);
    const skill = await installedSkill();
    expect(skill).toContain('**Machine frameworks: HIPAA.**');
    expect(skill).not.toContain('**Machine frameworks: GDPR.**');
  });
});
