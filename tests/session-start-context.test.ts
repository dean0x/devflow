import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFile, execFileSync } from 'node:child_process';

const CONTEXT_HOOK_RUN_MS = 30_000;

async function mkTmpHome(): Promise<string> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-hook-home-'));
  await fs.mkdir(path.join(home, '.devflow', 'logs'), { recursive: true });
  return home;
}

/**
 * Hook environment: an explicit HOME on every invocation — the hooks resolve
 * user-scope state from `$HOME/.devflow` and nothing else (D-ONE-HOME).
 */
function hookEnv(home: string): NodeJS.ProcessEnv {
  return { ...process.env, HOME: home };
}

describe('session-start-context hook integration', { timeout: CONTEXT_HOOK_RUN_MS }, () => {
  let tmpDir: string;
  let tmpHome: string;
  const hookPath = path.resolve(__dirname, '..', 'src', 'assets', 'scripts', 'hooks', 'session-start-context');

  /** Run the hook against the seeded temp HOME. Never the developer's own. */
  function runHook(cwd: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile('bash', [hookPath], { timeout: CONTEXT_HOOK_RUN_MS, env: hookEnv(tmpHome) }, (err, stdout, stderr) => {
        if (err) return reject(new Error(`Hook failed: ${err.message}\nstderr: ${stderr}`));
        resolve(stdout);
      });
      child.stdin?.write(JSON.stringify({ cwd }));
      child.stdin?.end();
    });
  }

  beforeEach(async () => {
    tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-context-hook-test-')));
    tmpHome = await mkTmpHome();
    // Project context is injected only in a git project (D-HOOKS-GIT-ONLY). The project is a
    // real repository: an empty `.git` folder is none, git would not answer the check of the
    // curation folders, and curation would pause.
    execFileSync('git', ['init', '-q'], { cwd: tmpDir, stdio: 'pipe', timeout: CONTEXT_HOOK_RUN_MS });
    await fs.mkdir(path.join(tmpDir, '.devflow', 'curation'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
    await fs.rm(tmpHome, { recursive: true, force: true });
  });

  it('injects PROJECT DECISIONS TL;DR from decisions files', async () => {
    await fs.writeFile(
      path.join(tmpDir, '.devflow', 'curation', 'decisions.md'),
      '<!-- TL;DR: 2 decisions. Key: ADR-001 Result types, ADR-002 Single-coder -->\n# Architectural Decisions',
    );
    await fs.writeFile(
      path.join(tmpDir, '.devflow', 'curation', 'pitfalls.md'),
      '<!-- TL;DR: 1 pitfall. Key: PF-001 Synthesizer glob -->\n# Known Pitfalls',
    );

    const output = await runHook(tmpDir);
    const json = JSON.parse(output);
    const ctx = json.hookSpecificOutput.additionalContext;

    expect(ctx).toContain('PROJECT DECISIONS (TL;DR)');
    expect(ctx).toContain('2 decisions. Key: ADR-001 Result types, ADR-002 Single-coder');
    expect(ctx).toContain('1 pitfall. Key: PF-001 Synthesizer glob');
  });

  it('produces no leading newlines when only decisions files exist', async () => {
    await fs.writeFile(
      path.join(tmpDir, '.devflow', 'curation', 'decisions.md'),
      '<!-- TL;DR: 1 decision. Key: ADR-001 Test -->\n# Architectural Decisions',
    );

    const output = await runHook(tmpDir);
    const json = JSON.parse(output);
    const ctx = json.hookSpecificOutput.additionalContext;

    expect(ctx).not.toMatch(/^\n/);
    expect(ctx).toMatch(/^---/);
  });

  it('does not include PROJECT DECISIONS section when no decisions files exist', async () => {
    // Empty tmpDir with decisions dir but no decisions files
    const output = await runHook(tmpDir);
    if (output.trim()) {
      const json = JSON.parse(output);
      const ctx = json.hookSpecificOutput.additionalContext;
      expect(ctx).not.toContain('PROJECT DECISIONS');
    }
    // If no output at all, that's also correct
  });
});
