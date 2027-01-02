import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { exec, execFileSync } from 'child_process';
import { stripVTControlCharacters } from 'node:util';
import * as p from '@clack/prompts';
import { addMemoryHooks, removeMemoryHooks, hasMemoryHooks, countMemoryHooks, convergeMemoryHooks, cleanQueueFiles, CLEAN_QUEUE_POOL_LIMIT, hasMemoryDir, filterProjectsWithMemory, memoryCommand, MEMORY_MIN_PERMISSION_VERSION } from '../src/cli/commands/memory.js';
import { readManifest, writeManifest } from '../src/core/manifest.js';
import { probeTrackedArea } from '../src/core/tracked-areas.js';
import { makeManifest } from './helpers.js';

vi.mock('@clack/prompts', { spy: true });

// A pass-through spy: every test below runs the real probe unless it swaps one in.
vi.mock('../src/core/tracked-areas.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/tracked-areas.js')>();
  return { ...actual, probeTrackedArea: vi.fn(actual.probeTrackedArea) };
});

/**
 * Seed a temp HOME that stands in for `~/.devflow`.
 *
 * Both hook-integration describes below spawn hooks that source `hook-log-init`,
 * which calls `devflow_log_dir` and so `mkdir -p "$HOME/.devflow/logs/<slug>"`
 * unconditionally; `session-start-context` additionally reads user-scope state —
 * the global curation.json, and the tracker manifest and its `.tracker.enabled`
 * sentinel — out of `$HOME/.devflow`. Every invocation therefore
 * passes an explicit HOME, so no assertion here writes to, or is decided by, the
 * developer's real machine.
 *
 * SEEDED, never empty: the log directory the hook actually writes into
 * is created, so a green run means the hook reached its gates rather than
 * tripping over a missing path.
 */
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

describe('memory --status', () => {
  it.each(['win32', 'darwin'] as const)('reports the state on %s with the saved switch on', async platform => {
    const home = await mkTmpHome();
    const info = vi.spyOn(p.log, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(p.log, 'warn').mockImplementation(() => {});
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(home);
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
    vi.stubEnv('HOME', home);
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, '.claude'));
    try {
      await fs.writeFile(path.join(home, '.devflow', 'manifest.json'), '{"features":{"memory":true}}');
      await fs.writeFile(path.join(home, '.devflow', 'config.json'), '{"features":{"memory":false}}');
      execFileSync('git', ['init', '-q'], { cwd: home });
      execFileSync('git', ['add', '-f', '.devflow/config.json'], { cwd: home });
      await memoryCommand.parseAsync(['--status'], { from: 'user' });

      const lines = info.mock.calls.map(([line]) => stripVTControlCharacters(line));
      expect(lines).toEqual(platform === 'win32'
        ? ['Working memory does not work on Windows. Working memory stays off.']
        : ['Working memory: enabled, but 0/3 hooks registered — run devflow memory --enable to fix']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('.devflow/config.json'));
    } finally {
      memoryCommand.setOptionValue('status', undefined);
      for (const spy of [info, warn, cwd, platformSpy]) spy.mockRestore();
      vi.unstubAllEnvs();
      await fs.rm(home, { recursive: true, force: true });
    }
  });
});

describe('addMemoryHooks', () => {
  it('adds all 3 memory hook types to empty settings', () => {
    const result = addMemoryHooks('{}', '/home/user/.devflow');
    const settings = JSON.parse(result);

    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.SessionStart).toHaveLength(1);
    expect(settings.hooks.PreCompact).toHaveLength(1);
    expect(settings.hooks.UserPromptSubmit).toBeUndefined();
    expect(settings.hooks.SessionEnd).toBeUndefined();
    expect(settings.hooks.Stop[0].hooks[0].command).toContain('memory-worker');
    expect(settings.hooks.SessionStart[0].hooks[0].command).toContain('session-start-memory');
    expect(settings.hooks.PreCompact[0].hooks[0].command).toContain('pre-compact-memory');
  });

  it('does not touch UserPromptSubmit — owned by capture.ts, not memory.ts', () => {
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook preamble' }] }],
      },
    });
    const result = addMemoryHooks(input, '/home/user/.devflow');
    const settings = JSON.parse(result);

    expect(settings.hooks.UserPromptSubmit).toHaveLength(1);
    expect(settings.hooks.UserPromptSubmit[0].hooks[0].command).toContain('preamble');
    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.SessionStart).toHaveLength(1);
    expect(settings.hooks.PreCompact).toHaveLength(1);
  });

  it('is idempotent — calling twice returns identical JSON', () => {
    const first = addMemoryHooks('{}', '/home/user/.devflow');
    const second = addMemoryHooks(first, '/home/user/.devflow');

    expect(second).toBe(first);
  });

  it('adds only missing hooks when partial state (1 hook missing)', () => {
    const input = JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook memory-worker', timeout: 10 }] }],
        SessionStart: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-start-memory', timeout: 10 }] }],
      },
    });
    const result = addMemoryHooks(input, '/home/user/.devflow');
    const settings = JSON.parse(result);

    // Existing hooks preserved
    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.SessionStart).toHaveLength(1);
    // Missing hook added
    expect(settings.hooks.PreCompact).toHaveLength(1);
    expect(settings.hooks.PreCompact[0].hooks[0].command).toContain('pre-compact-memory');
  });

  it('creates hooks object if missing', () => {
    const input = JSON.stringify({ statusLine: { type: 'command' } });
    const result = addMemoryHooks(input, '/home/user/.devflow');
    const settings = JSON.parse(result);

    expect(settings.hooks).toBeDefined();
    expect(settings.hooks.Stop).toHaveLength(1);
  });

  it('uses correct devflowDir path in command via run-hook wrapper', () => {
    const result = addMemoryHooks('{}', '/custom/path/.devflow');
    const settings = JSON.parse(result);

    expect(settings.hooks.Stop[0].hooks[0].command).toContain('/custom/path/.devflow/scripts/hooks/run-hook');
    expect(settings.hooks.Stop[0].hooks[0].command).toContain('memory-worker');
    expect(settings.hooks.SessionStart[0].hooks[0].command).toContain('run-hook');
    expect(settings.hooks.SessionStart[0].hooks[0].command).toContain('session-start-memory');
    expect(settings.hooks.PreCompact[0].hooks[0].command).toContain('run-hook');
    expect(settings.hooks.PreCompact[0].hooks[0].command).toContain('pre-compact-memory');
  });

  it('preserves other settings (statusLine, env)', () => {
    const input = JSON.stringify({
      statusLine: { type: 'command', command: 'statusline.sh' },
      env: { SOME_VAR: '1' },
    });
    const result = addMemoryHooks(input, '/home/user/.devflow');
    const settings = JSON.parse(result);

    expect(settings.statusLine.command).toBe('statusline.sh');
    expect(settings.env.SOME_VAR).toBe('1');
    expect(settings.hooks.Stop).toHaveLength(1);
  });

  it('sets timeout to 10 for all hooks', () => {
    const result = addMemoryHooks('{}', '/home/user/.devflow');
    const settings = JSON.parse(result);

    expect(settings.hooks.Stop[0].hooks[0].timeout).toBe(10);
    expect(settings.hooks.SessionStart[0].hooks[0].timeout).toBe(10);
    expect(settings.hooks.PreCompact[0].hooks[0].timeout).toBe(10);
  });
});

describe('removeMemoryHooks', () => {
  it('removes all 3 memory hook types', () => {
    const withHooks = addMemoryHooks('{}', '/home/user/.devflow');
    const result = removeMemoryHooks(withHooks);
    const settings = JSON.parse(result);

    expect(settings.hooks).toBeUndefined();
  });

  it('does not touch UserPromptSubmit — owned by capture.ts, not memory.ts', () => {
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook preamble' }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook capture-prompt' }] },
        ],
        Stop: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook memory-worker' }] }],
      },
    });
    const result = removeMemoryHooks(input);
    const settings = JSON.parse(result);

    // UserPromptSubmit is untouched — both entries survive; only Stop is cleared
    expect(settings.hooks.UserPromptSubmit).toHaveLength(2);
    expect(settings.hooks.Stop).toBeUndefined();
  });

  it('is idempotent — safe to call when not present', () => {
    const input = JSON.stringify({
      hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'other.sh' }] }] },
    });
    const result = removeMemoryHooks(input);

    expect(result).toBe(input);
  });

  it('cleans empty hook type arrays', () => {
    const input = JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook memory-worker' }] }],
      },
    });
    const result = removeMemoryHooks(input);
    const settings = JSON.parse(result);

    expect(settings.hooks).toBeUndefined();
  });

  it('cleans empty hooks object when all arrays removed', () => {
    const withHooks = addMemoryHooks('{}', '/home/user/.devflow');
    const result = removeMemoryHooks(withHooks);
    const settings = JSON.parse(result);

    expect(settings.hooks).toBeUndefined();
  });

  it('removes only the hooks that exist (partial)', () => {
    const input = JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook memory-worker' }] }],
        // SessionStart, PreCompact already missing
      },
    });
    const result = removeMemoryHooks(input);
    const settings = JSON.parse(result);

    expect(settings.hooks).toBeUndefined();
  });

  it('preserves other settings', () => {
    const input = JSON.stringify({
      statusLine: { type: 'command' },
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook memory-worker' }] }],
        SessionStart: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-start-memory' }] }],
        PreCompact: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook pre-compact-memory' }] }],
      },
    });
    const result = removeMemoryHooks(input);
    const settings = JSON.parse(result);

    expect(settings.statusLine).toEqual({ type: 'command' });
  });

  it('toggle cycle: enable → disable → enable produces clean state', () => {
    const enabled = addMemoryHooks('{}', '/home/user/.devflow');
    const disabled = removeMemoryHooks(enabled);
    const reEnabled = addMemoryHooks(disabled, '/home/user/.devflow');
    const settings = JSON.parse(reEnabled);

    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.SessionStart).toHaveLength(1);
    expect(settings.hooks.PreCompact).toHaveLength(1);
  });
});

describe('hasMemoryHooks', () => {
  it('returns true when all 3 memory hooks present', () => {
    const withHooks = addMemoryHooks('{}', '/home/user/.devflow');
    expect(hasMemoryHooks(withHooks)).toBe(true);
  });

  it('returns false when none present', () => {
    expect(hasMemoryHooks('{}')).toBe(false);
  });

  it('returns false when partial (1 of 3)', () => {
    const input = JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook memory-worker' }] }],
      },
    });
    expect(hasMemoryHooks(input)).toBe(false);
  });

  it('returns false when partial (2 of 3 — missing PreCompact)', () => {
    const input = JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook memory-worker' }] }],
        SessionStart: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-start-memory' }] }],
      },
    });
    expect(hasMemoryHooks(input)).toBe(false);
  });

  it('returns false when only unrelated hooks (e.g. ambient preamble) are present', () => {
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'preamble' }] }],
      },
    });
    expect(hasMemoryHooks(input)).toBe(false);
  });
});

describe('countMemoryHooks', () => {
  it('returns 3 when all memory hooks present', () => {
    const withHooks = addMemoryHooks('{}', '/home/user/.devflow');
    expect(countMemoryHooks(withHooks)).toBe(3);
  });

  it('returns 0 when none present', () => {
    expect(countMemoryHooks('{}')).toBe(0);
  });

  it('returns correct partial count (2 of 3)', () => {
    const input = JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook memory-worker' }] }],
        SessionStart: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-start-memory' }] }],
      },
    });
    expect(countMemoryHooks(input)).toBe(2);
  });

  it('does not count unrelated UserPromptSubmit hooks toward the memory count', () => {
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: '/path/preamble' }] }],
        Stop: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook memory-worker' }] }],
        SessionStart: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-start-memory' }] }],
        PreCompact: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook pre-compact-memory' }] }],
      },
    });
    expect(countMemoryHooks(input)).toBe(3);
  });
});

describe('countMemoryHooks accepts parsed Settings', () => {
  it('accepts a parsed Settings object (not just JSON string)', () => {
    const settings = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook memory-worker', timeout: 10 }] }],
        SessionStart: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook session-start-memory', timeout: 10 }] }],
        PreCompact: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook pre-compact-memory', timeout: 10 }] }],
      },
    };
    expect(countMemoryHooks(settings)).toBe(3);
    expect(hasMemoryHooks(settings)).toBe(true);
  });

  it('accepts parsed Settings with no hooks', () => {
    const settings = {};
    expect(countMemoryHooks(settings)).toBe(0);
    expect(hasMemoryHooks(settings)).toBe(false);
  });

  it('accepts parsed Settings with partial hooks', () => {
    const settings = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook memory-worker', timeout: 10 }] }],
        SessionStart: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook session-start-memory', timeout: 10 }] }],
      },
    };
    expect(countMemoryHooks(settings)).toBe(2);
    expect(hasMemoryHooks(settings)).toBe(false);
  });
});

describe('hasMemoryDir', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-hasMemoryDir-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns true when .devflow/memory/ directory exists', async () => {
    await fs.mkdir(path.join(tmpDir, '.devflow', 'memory'), { recursive: true });
    expect(await hasMemoryDir(tmpDir)).toBe(true);
  });

  it('returns false when .devflow/memory/ directory does not exist', async () => {
    expect(await hasMemoryDir(tmpDir)).toBe(false);
  });

  it('returns false when root itself does not exist', async () => {
    expect(await hasMemoryDir(path.join(tmpDir, 'nonexistent'))).toBe(false);
  });
});

describe('filterProjectsWithMemory', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-filterProjects-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns empty array when no git roots provided', async () => {
    expect(await filterProjectsWithMemory([])).toEqual([]);
  });

  it('returns only projects that have .devflow/memory/', async () => {
    const projA = path.join(tmpDir, 'projA');
    const projB = path.join(tmpDir, 'projB');
    const projC = path.join(tmpDir, 'projC');
    await fs.mkdir(path.join(projA, '.devflow', 'memory'), { recursive: true });
    await fs.mkdir(projB, { recursive: true }); // no .devflow/memory/
    await fs.mkdir(path.join(projC, '.devflow', 'memory'), { recursive: true });

    const result = await filterProjectsWithMemory([projA, projB, projC]);
    expect(result).toEqual([projA, projC]);
  });

  it('returns empty array when no projects have .memory/', async () => {
    const projA = path.join(tmpDir, 'projA');
    await fs.mkdir(projA, { recursive: true });
    expect(await filterProjectsWithMemory([projA])).toEqual([]);
  });
});

describe('cleanQueueFiles', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-cleanQueue-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns cleaned=0 when no projects provided', async () => {
    const result = await cleanQueueFiles([]);
    expect(result).toEqual({ cleaned: 0, projects: [], refused: [], paused: [] });
  });

  it('cleans both queue files when both exist', async () => {
    const memDir = path.join(tmpDir, '.devflow', 'memory');
    await fs.mkdir(memDir, { recursive: true });
    await fs.writeFile(path.join(memDir, '.pending-turns.jsonl'), '{"role":"user"}');
    await fs.writeFile(path.join(memDir, '.pending-turns.processing'), '{"role":"user"}');

    const result = await cleanQueueFiles([tmpDir]);
    expect(result.cleaned).toBe(1);
    expect(result.projects).toEqual([tmpDir]);
    await expect(fs.access(path.join(memDir, '.pending-turns.jsonl'))).rejects.toThrow();
    await expect(fs.access(path.join(memDir, '.pending-turns.processing'))).rejects.toThrow();
  });

  it('cleans only .pending-turns.jsonl when only that file exists', async () => {
    const memDir = path.join(tmpDir, '.devflow', 'memory');
    await fs.mkdir(memDir, { recursive: true });
    await fs.writeFile(path.join(memDir, '.pending-turns.jsonl'), '{"role":"user"}');

    const result = await cleanQueueFiles([tmpDir]);
    expect(result.cleaned).toBe(1);
    await expect(fs.access(path.join(memDir, '.pending-turns.jsonl'))).rejects.toThrow();
  });

  it('returns cleaned=0 when neither queue file exists', async () => {
    const memDir = path.join(tmpDir, '.devflow', 'memory');
    await fs.mkdir(memDir, { recursive: true });

    const result = await cleanQueueFiles([tmpDir]);
    expect(result).toEqual({ cleaned: 0, projects: [], refused: [], paused: [] });
  });

  // D-CLI-NO-SYMLINK: `devflow memory --clear` walks every known project, and a
  // repository can commit .devflow or .devflow/memory as a link to a folder elsewhere.
  for (const linked of ['.devflow', path.join('.devflow', 'memory')]) {
    it(`refuses a project whose ${linked} is a link: deletes nothing where it points, and names the link (D-CLI-NO-SYMLINK)`, async () => {
      vi.stubEnv('HOME', path.join(tmpDir, 'home'));
      try {
        const outside = path.join(tmpDir, 'outside');
        const queueDir = linked === '.devflow' ? path.join(outside, 'memory') : outside;
        await fs.mkdir(queueDir, { recursive: true });
        const files = ['.pending-turns.jsonl', '.pending-turns.processing'].map(f => path.join(queueDir, f));
        for (const file of files) await fs.writeFile(file, 'a file outside the project\n');
        const project = path.join(tmpDir, 'linked-project');
        await fs.mkdir(path.join(project, '.devflow'), { recursive: true });
        if (linked === '.devflow') await fs.rm(path.join(project, '.devflow'), { recursive: true });
        await fs.symlink(outside, path.join(project, linked));
        const plain = path.join(tmpDir, 'plain-project');
        await fs.mkdir(path.join(plain, '.devflow', 'memory'), { recursive: true });
        await fs.writeFile(path.join(plain, '.devflow', 'memory', '.pending-turns.jsonl'), 'data');

        const result = await cleanQueueFiles([project, plain]);

        const kept = await Promise.all(files.map(file => fs.access(file).then(() => true, () => false)));
        expect(kept, 'nothing is deleted through the link').toEqual([true, true]);
        expect(result).toEqual({ cleaned: 1, projects: [plain], refused: [path.join(project, linked)], paused: [] });
      } finally {
        vi.unstubAllEnvs();
      }
    });
  }

  it('skips projects where lock directory is present', async () => {
    const memDir = path.join(tmpDir, '.devflow', 'memory');
    await fs.mkdir(memDir, { recursive: true });
    await fs.writeFile(path.join(memDir, '.pending-turns.jsonl'), '{"role":"user"}');
    // Create the lock directory to simulate active background updater
    await fs.mkdir(path.join(memDir, '.working-memory.lock'), { recursive: true });

    const result = await cleanQueueFiles([tmpDir]);
    expect(result).toEqual({ cleaned: 0, projects: [], refused: [], paused: [] });
    // File should remain untouched
    await expect(fs.access(path.join(memDir, '.pending-turns.jsonl'))).resolves.toBeUndefined();
  });

  it('cleans multiple projects in parallel', async () => {
    const projA = path.join(tmpDir, 'projA');
    const projB = path.join(tmpDir, 'projB');
    const projC = path.join(tmpDir, 'projC');

    for (const proj of [projA, projB, projC]) {
      await fs.mkdir(path.join(proj, '.devflow', 'memory'), { recursive: true });
      await fs.writeFile(path.join(proj, '.devflow', 'memory', '.pending-turns.jsonl'), '{"role":"user"}');
    }

    const result = await cleanQueueFiles([projA, projB, projC]);
    expect(result.cleaned).toBe(3);
    expect(result.projects).toContain(projA);
    expect(result.projects).toContain(projB);
    expect(result.projects).toContain(projC);
  });

  it('starts at most CLEAN_QUEUE_POOL_LIMIT area probes at once, however many projects are known', async () => {
    const actualProbe = (await vi.importActual<typeof import('../src/core/tracked-areas.js')>('../src/core/tracked-areas.js')).probeTrackedArea;
    let inFlight = 0;
    let peak = 0;
    vi.mocked(probeTrackedArea).mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return { answer: 'untracked', cause: null };
    });
    try {
      const projects: string[] = [];
      for (let i = 0; i < CLEAN_QUEUE_POOL_LIMIT * 3; i += 1) {
        const project = path.join(tmpDir, `project-${i}`);
        await fs.mkdir(path.join(project, '.devflow', 'memory'), { recursive: true });
        await fs.writeFile(path.join(project, '.devflow', 'memory', '.pending-turns.jsonl'), 'data');
        projects.push(project);
      }

      const result = await cleanQueueFiles(projects);

      expect(result.cleaned, 'every project is still cleaned').toBe(projects.length);
      expect(peak, 'the probes ran side by side').toBeGreaterThan(1);
      expect(peak, 'but never more than the bound at once').toBeLessThanOrEqual(CLEAN_QUEUE_POOL_LIMIT);
    } finally {
      vi.mocked(probeTrackedArea).mockImplementation(actualProbe);
    }
  });

  it('cleans unlocked projects and skips locked ones in same batch', async () => {
    const locked = path.join(tmpDir, 'locked');
    const unlocked = path.join(tmpDir, 'unlocked');

    await fs.mkdir(path.join(locked, '.devflow', 'memory', '.working-memory.lock'), { recursive: true });
    await fs.writeFile(path.join(locked, '.devflow', 'memory', '.pending-turns.jsonl'), 'data');

    await fs.mkdir(path.join(unlocked, '.devflow', 'memory'), { recursive: true });
    await fs.writeFile(path.join(unlocked, '.devflow', 'memory', '.pending-turns.jsonl'), 'data');

    const result = await cleanQueueFiles([locked, unlocked]);
    expect(result.cleaned).toBe(1);
    expect(result.projects).toEqual([unlocked]);
  });
});

describe('removeMemoryHooks accepts parsed Settings', () => {
  it('accepts a parsed Settings object and returns JSON string', () => {
    const settings = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook memory-worker', timeout: 10 }] }],
        SessionStart: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook session-start-memory', timeout: 10 }] }],
        PreCompact: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook pre-compact-memory', timeout: 10 }] }],
      },
    };
    const result = removeMemoryHooks(settings);
    const parsed = JSON.parse(result);
    expect(parsed.hooks).toBeUndefined();
  });

  it('does not mutate the original Settings object when passed by reference', () => {
    const settings = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook memory-worker', timeout: 10 }] }],
      },
    };
    removeMemoryHooks(settings);
    // Original must be unchanged
    expect(settings.hooks.Stop).toHaveLength(1);
  });

  it('consistent API: string and Settings produce same result', () => {
    const settingsObj = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command' as const, command: '/path/.devflow/scripts/hooks/run-hook memory-worker', timeout: 10 }] }],
      },
    };
    const resultFromObj = removeMemoryHooks(settingsObj);
    const resultFromStr = removeMemoryHooks(JSON.stringify(settingsObj));
    expect(JSON.parse(resultFromObj)).toEqual(JSON.parse(resultFromStr));
  });
});

describe('session-start-memory hook integration', () => {
  let tmpDir: string;
  let tmpHome: string;
  const hookPath = path.resolve(__dirname, '..', 'src', 'assets', 'scripts', 'hooks', 'session-start-memory');

  /** Run the hook against the seeded temp HOME. Never the developer's own. */
  function runHook(cwd: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = exec(`bash "${hookPath}"`, { timeout: 5000, env: hookEnv(tmpHome) }, (err, stdout, stderr) => {
        if (err) return reject(new Error(`Hook failed: ${err.message}\nstderr: ${stderr}`));
        resolve(stdout);
      });
      child.stdin?.write(JSON.stringify({ cwd }));
      child.stdin?.end();
    });
  }

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-hook-test-'));
    tmpHome = await mkTmpHome();
    await fs.mkdir(path.join(tmpDir, '.devflow', 'curation'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
    await fs.rm(tmpHome, { recursive: true, force: true });
  });

  it('does not include PROJECT DECISIONS section (decisions TL;DR moved to session-start-context)', async () => {
    // Decisions TL;DR injection moved from session-start-memory to session-start-context.
    // session-start-memory only handles working memory (WORKING-MEMORY.md).
    await fs.writeFile(
      path.join(tmpDir, '.devflow', 'curation', 'decisions.md'),
      '<!-- TL;DR: 2 decisions. Key: ADR-001 Result types, ADR-002 Single-coder -->\n# Architectural Decisions',
    );

    const output = await runHook(tmpDir);
    // With only decisions files (no WORKING-MEMORY.md), session-start-memory outputs nothing
    expect(output.trim()).toBe('');
  });

  it('does not include PROJECT DECISIONS section when no decisions files exist', async () => {
    // Empty tmpDir with just the directories — no decisions files, no WORKING-MEMORY.md
    const output = await runHook(tmpDir);
    // session-start-memory produces no output when there is no WORKING-MEMORY.md
    expect(output.trim()).toBe('');
  });
});

// The hook execs node once to ask whether git tracks the curation folders; the exec bound and
// the test bound carry the macOS stall of a first node exec (7 s).
const CONTEXT_HOOK_RUN_MS = 12_000;

describe('session-start-context hook integration', { timeout: CONTEXT_HOOK_RUN_MS }, () => {
  let tmpDir: string;
  let tmpHome: string;
  const hookPath = path.resolve(__dirname, '..', 'src', 'assets', 'scripts', 'hooks', 'session-start-context');

  /** Run the hook against the seeded temp HOME. Never the developer's own. */
  function runHook(cwd: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = exec(`bash "${hookPath}"`, { timeout: CONTEXT_HOOK_RUN_MS, env: hookEnv(tmpHome) }, (err, stdout, stderr) => {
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
    await fs.writeFile(path.join(tmpHome, '.devflow', 'manifest.json'), '{}');
    // Project context is injected only in a git project (D-HOOKS-GIT-ONLY). The project is a
    // real repository: an empty `.git` folder is none, git would not answer the check of the
    // curation folders, and curation would pause.
    execFileSync('git', ['init', '-q'], { cwd: tmpDir, stdio: 'pipe' });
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

describe('removeMemoryHooks removes legacy hook registrations', () => {
  it('removes sidecar-dispatch from UserPromptSubmit (v3 sidecar→dream rename) — legacy sweep only, UserPromptSubmit untouched otherwise', () => {
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook sidecar-dispatch', timeout: 10 }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook preamble', timeout: 10 }] },
        ],
      },
    });
    const result = removeMemoryHooks(input);
    const settings = JSON.parse(result);

    // sidecar-dispatch removed; preamble preserved
    expect(settings.hooks.UserPromptSubmit).toHaveLength(1);
    expect(settings.hooks.UserPromptSubmit[0].hooks[0].command).toContain('preamble');
  });

  it('removes sidecar-capture from Stop (v3 sidecar→dream rename)', () => {
    const input = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook sidecar-capture', timeout: 10 }] },
        ],
      },
    });
    const result = removeMemoryHooks(input);
    const settings = JSON.parse(result);
    expect(settings.hooks).toBeUndefined();
  });

  it('removes sidecar-evaluate from SessionEnd (v3 sidecar→dream rename)', () => {
    const input = JSON.stringify({
      hooks: {
        SessionEnd: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook sidecar-evaluate', timeout: 10 }] },
        ],
      },
    });
    const result = removeMemoryHooks(input);
    const settings = JSON.parse(result);
    expect(settings.hooks).toBeUndefined();
  });

  it('removes prompt-capture-memory from UserPromptSubmit', () => {
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook prompt-capture-memory', timeout: 10 }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook preamble', timeout: 10 }] },
        ],
      },
    });
    const result = removeMemoryHooks(input);
    const settings = JSON.parse(result);

    // prompt-capture-memory removed; preamble preserved
    expect(settings.hooks.UserPromptSubmit).toHaveLength(1);
    expect(settings.hooks.UserPromptSubmit[0].hooks[0].command).toContain('preamble');
  });

  it('removes stop-update-memory and stop-update-learning from Stop', () => {
    const input = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook stop-update-memory', timeout: 10 }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook stop-update-learning', timeout: 10 }] },
        ],
      },
    });
    const result = removeMemoryHooks(input);
    const settings = JSON.parse(result);

    expect(settings.hooks).toBeUndefined();
  });

  it('removes session-end-learning, session-end-decisions, session-end-knowledge-refresh from SessionEnd', () => {
    const input = JSON.stringify({
      hooks: {
        SessionEnd: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-end-learning', timeout: 10 }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-end-decisions', timeout: 10 }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-end-knowledge-refresh', timeout: 10 }] },
        ],
      },
    });
    const result = removeMemoryHooks(input);
    const settings = JSON.parse(result);

    // Legacy pre-sidecar SessionEnd hooks removed via LEGACY_HOOK_MARKERS
    expect(settings.hooks).toBeUndefined();
  });

  it('removes the dream-dispatch/dream-capture/dream-evaluate marker pipeline (dream system simplification)', () => {
    // Upgrading users still carry the pre-cutover dream-* hook registrations —
    // these are swept via LEGACY_HOOK_MARKERS, not MEMORY_HOOK_CONFIG (which no
    // longer includes UserPromptSubmit or SessionEnd at all).
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook dream-dispatch', timeout: 10 }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook preamble', timeout: 10 }] },
        ],
        Stop: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook dream-capture', timeout: 10 }] },
        ],
        SessionEnd: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook dream-evaluate', timeout: 10 }] },
        ],
      },
    });
    const result = removeMemoryHooks(input);
    const settings = JSON.parse(result);

    // dream-dispatch removed; preamble preserved
    expect(settings.hooks.UserPromptSubmit).toHaveLength(1);
    expect(settings.hooks.UserPromptSubmit[0].hooks[0].command).toContain('preamble');
    // Stop and SessionEnd cleared entirely (only legacy entries were present)
    expect(settings.hooks.Stop).toBeUndefined();
    expect(settings.hooks.SessionEnd).toBeUndefined();
  });

  it('handles mix of old and new hooks — removes all legacy, preserves current registrations', () => {
    // Simulate an upgrading user with both old and new hooks installed
    const input = JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook prompt-capture-memory', timeout: 10 }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook dream-dispatch', timeout: 10 }] },
        ],
        Stop: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook stop-update-memory', timeout: 10 }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook dream-capture', timeout: 10 }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook memory-worker', timeout: 10 }] },
        ],
        SessionEnd: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-end-learning', timeout: 10 }] },
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook dream-evaluate', timeout: 10 }] },
        ],
        SessionStart: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-start-memory', timeout: 10 }] },
        ],
        PreCompact: [
          { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook pre-compact-memory', timeout: 10 }] },
        ],
      },
    });
    const result = removeMemoryHooks(input);
    const settings = JSON.parse(result);

    // Every entry present (across both legacy-swept and current MEMORY_HOOK_CONFIG
    // arrays) was either a legacy marker or a current memory hook, so nothing
    // survives — the whole `hooks` object is cleaned up entirely.
    expect(settings.hooks).toBeUndefined();
  });
});

/**
 * D-EXACT-HOOK-OWNER: a memory hook is devflow's only when its command ends in
 * `/scripts/hooks/run-hook <marker>` — or a form an earlier release registered
 * (the v1 direct `.sh` scripts, the retired run-hook markers) — under any
 * directory. A user's hook that merely contains a marker word is theirs, and
 * removal takes devflow's single hook out of a shared matcher group.
 */
describe('memory hook ownership is exact (#391)', () => {
  const DEVFLOW = '/home/user/.devflow';
  const run = (marker: string) => `${DEVFLOW}/scripts/hooks/run-hook ${marker}`;
  /** User groups: every hook mentions a memory or legacy marker, none is devflow's. */
  const USER_STOP = { hooks: [
    { type: 'command', command: '~/bin/memory-worker --beep', timeout: 3 },
    { type: 'command', command: 'echo stop-update-memory dream-capture >> /tmp/log' },
    { type: 'command', command: '/opt/tools/run-hook memory-worker' },
  ] };
  const USER_SESSION = { matcher: 'startup', hooks: [
    { type: 'command', command: 'my-session-start-memory-banner' },
  ] };
  const USER_COMPACT = { hooks: [{ type: 'command', command: 'notify pre-compact-memory.sh done' }] };
  const USER_PROMPT = { hooks: [{ type: 'command', command: '~/bin/prompt-capture-memory' }] };
  const USER_END = { hooks: [{ type: 'command', command: 'log session-end-learning' }] };
  const userSettings = (): string => JSON.stringify({ hooks: {
    Stop: [USER_STOP], SessionStart: [USER_SESSION], PreCompact: [USER_COMPACT],
    UserPromptSubmit: [USER_PROMPT], SessionEnd: [USER_END],
  } }, null, 2) + '\n';

  it('user hooks that contain a memory marker word are not memory hooks', () => {
    expect(countMemoryHooks(userSettings())).toBe(0);
  });

  it('disable on settings holding only user groups is a byte-identical no-op', () => {
    const input = userSettings();
    expect(removeMemoryHooks(input)).toBe(input);
  });

  it('enable registers devflow\'s three hooks after the byte-identical user groups', () => {
    const enabled = JSON.parse(convergeMemoryHooks(userSettings(), true, DEVFLOW));

    expect(enabled.hooks.Stop).toEqual([USER_STOP, { hooks: [{ type: 'command', command: run('memory-worker'), timeout: 10 }] }]);
    expect(enabled.hooks.SessionStart[0]).toEqual(USER_SESSION);
    expect(enabled.hooks.PreCompact[0]).toEqual(USER_COMPACT);
    expect(enabled.hooks.UserPromptSubmit).toEqual([USER_PROMPT]);
    expect(enabled.hooks.SessionEnd).toEqual([USER_END]);
  });

  it('enable → disable → enable (and a re-init) never touch the user groups', () => {
    const on = convergeMemoryHooks(userSettings(), true, DEVFLOW);
    const off = convergeMemoryHooks(on, false, DEVFLOW);
    const reinit = convergeMemoryHooks(on, true, DEVFLOW);

    expect(off).toBe(userSettings());
    expect(reinit).toBe(on);
  });

  it('removes only devflow\'s hooks from shared matcher groups and keeps the siblings in order', () => {
    const input = JSON.stringify({ hooks: {
      Stop: [{ hooks: [
        { type: 'command', command: run('capture-turn'), timeout: 10 },
        { type: 'command', command: run('memory-worker'), timeout: 10 },
        { type: 'command', command: 'say done' },
      ] }],
      SessionEnd: [{ hooks: [
        { type: 'command', command: 'say bye' },
        { type: 'command', command: run('dream-evaluate'), timeout: 10 },
      ] }],
    } });

    const settings = JSON.parse(removeMemoryHooks(input));

    expect(settings.hooks).toEqual({
      Stop: [{ hooks: [
        { type: 'command', command: run('capture-turn'), timeout: 10 },
        { type: 'command', command: 'say done' },
      ] }],
      SessionEnd: [{ hooks: [{ type: 'command', command: 'say bye' }] }],
    });
  });

  it.each([
    ['Stop', 'v1 stop-update-memory.sh', '/Users/u/.devflow/scripts/hooks/stop-update-memory.sh'],
    ['SessionStart', 'v1 session-start-memory.sh', '/Users/u/.devflow/scripts/hooks/session-start-memory.sh'],
    ['PreCompact', 'v1 pre-compact-memory.sh', '/Users/u/.devflow/scripts/hooks/pre-compact-memory.sh'],
    ['Stop', 'run-hook stop-update-memory', '/srv/old/.devflow/scripts/hooks/run-hook stop-update-memory'],
    ['Stop', 'run-hook stop-update-learning', '/srv/old/.devflow/scripts/hooks/run-hook stop-update-learning'],
    ['UserPromptSubmit', 'run-hook prompt-capture-memory', '/srv/old/.devflow/scripts/hooks/run-hook prompt-capture-memory'],
    ['SessionEnd', 'run-hook session-end-decisions', '/srv/old/.devflow/scripts/hooks/run-hook session-end-decisions'],
    ['Stop', 'a current hook under another directory', '/srv/old/.devflow/scripts/hooks/run-hook memory-worker'],
    ['PreCompact', 'a Windows path', 'C:\\Users\\u\\.devflow\\scripts\\hooks\\run-hook pre-compact-memory'],
  ])('on %s, still recognises and removes an old install\'s %s hook', (event, _label, command) => {
    const input = JSON.stringify({ hooks: { [event]: [{ hooks: [{ type: 'command', command }] }] } });
    expect(JSON.parse(removeMemoryHooks(input)).hooks).toBeUndefined();
  });
});

describe('memory --enable (TP-19)', () => {
  const devflowDir = path.join(os.homedir(), '.devflow');
  const claudeDir = path.join(os.homedir(), '.claude');
  let exitCode: typeof process.exitCode;

  beforeEach(async () => {
    exitCode = process.exitCode;
    process.exitCode = 0;
    const manifest = makeManifest();
    await writeManifest(devflowDir, { ...manifest, features: { ...manifest.features, memory: false } });
    await fs.mkdir(claudeDir, { recursive: true });
    vi.mocked(p.note).mockImplementation(() => undefined);
    vi.spyOn(p.log, 'success').mockImplementation(() => undefined);
    vi.spyOn(p.log, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.exitCode = exitCode;
  });

  it('explains when working memory does not fit without asking a question', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Object.create(process.stdin, { isTTY: { value: true } }));
    vi.mocked(p.confirm).mockResolvedValue(false);
    vi.mocked(p.select).mockResolvedValue('cancel');

    await memoryCommand.parseAsync(['--enable'], { from: 'user' });

    expect(p.confirm).not.toHaveBeenCalled();
    expect(p.select).not.toHaveBeenCalled();
    expect((await readManifest(devflowDir))?.features.memory).toBe(true);
    expect(p.note).toHaveBeenCalledWith(expect.stringContaining('Working memory does not fit a session that runs other sessions.'), 'Working Memory');
    expect(p.note).toHaveBeenCalledWith(expect.stringContaining('Note limit: 8 KB (8,192 bytes).'), 'Working Memory');
  });

  it('refuses to enable memory on Windows before it prints the note', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');

    await memoryCommand.parseAsync(['--enable'], { from: 'user' });

    expect(process.exitCode).toBe(1);
    expect(p.log.error).toHaveBeenCalledWith('Working memory does not work on Windows. Working memory stays off.');
    expect(p.note).not.toHaveBeenCalled();
    expect((await readManifest(devflowDir))?.features.memory).toBe(false);
  });
});

describe('the memory worker version floor', () => {
  it('the worker script and the CLI hold the same floor', async () => {
    const hook = await fs.readFile(path.resolve(__dirname, '..', 'src', 'assets', 'scripts', 'hooks', 'background-memory-update'), 'utf-8');
    const held = hook.match(/^MEMORY_MIN_PERMISSION_VERSION="(\d+\.\d+\.\d+)"$/m);

    expect(held, 'the worker script declares the floor on a line of its own').not.toBeNull();
    expect(held?.[1]).toBe(MEMORY_MIN_PERMISSION_VERSION);
  });
});

it('keeps the memory note cap at 8,192 bytes (TP-50)', async () => {
  const hook = await fs.readFile(path.resolve(__dirname, '../src/assets/scripts/hooks/memory-permission'), 'utf-8');
  expect(hook).toMatch(/^MEMORY_NOTE_CAP_BYTES=8192$/m);
});
