/**
 * Tests for the disable guards for curation,
 * the session-start-context hook and hook registration utilities.
 *
 * Test order follows TDD RED-GREEN-REFACTOR.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { removeRetiredHooks } from '../src/cli/commands/legacy-hooks.js';
import { execSync } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { HOOK_RUN_ALLOWANCE_MS, NODE_EXEC_STALL_MS, seedSetupAgent } from './shell-hooks-helpers.js';

const HOOKS_DIR = path.resolve(__dirname, '..', 'src', 'assets', 'scripts', 'hooks');

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * A temp project inside a git checkout: the hooks scaffold and inject project
 * context only in a git project (D-HOOKS-GIT-ONLY). The project is a real repository in a
 * folder that is its own realpath: an empty `.git` folder is none, git would not answer the
 * check of the curation folders, and curation would pause.
 */
function mkTmpDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-config-disable-guards-test-')));
  execSync('git init -q', { cwd: dir, stdio: 'pipe', timeout: HOOK_RUN_ALLOWANCE_MS });
  return dir;
}

function mkCurationDir(base: string): void {
  fs.mkdirSync(path.join(base, '.devflow', 'curation'), { recursive: true });
}

function sessionInput(tmpDir: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ cwd: tmpDir, session_id: 'test-session', ...extra });
}

/**
 * Seed a temp HOME that stands in for `~/.devflow` (AC-3.22).
 *
 * `session-start-context` reads user-scope state — the global curation.json and,
 * since Section 3, the tracker manifest and its `.tracker.enabled` sentinel — out
 * of `$HOME/.devflow`. Every hook in this file additionally
 * sources `hook-log-init`, whose `devflow_log_dir` does an unconditional
 * `mkdir -p "$HOME/.devflow/logs/<slug>"`. Every hook invocation below therefore
 * passes an explicit HOME, so no assertion in
 * this file can be decided by — or leave a directory behind on — the developer's
 * real machine.
 *
 * SEEDED, never empty: the directory tree the hook actually reads is
 * created, so a green run here means the hook reached its gates and declined,
 * not that it tripped over a missing path.
 */
function mkTmpHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-config-disable-guards-home-'));
  fs.mkdirSync(path.join(home, '.devflow', 'logs'), { recursive: true });
  return home;
}

/**
 * A user-scope manifest holding `features` — where curation and
 * knowledge are switched for the machine (D-FEATURES-NARROW-ONLY).
 */
function writeManifest(home: string, features: Record<string, unknown>): void {
  fs.mkdirSync(path.join(home, '.devflow'), { recursive: true });
  fs.writeFileSync(path.join(home, '.devflow', 'manifest.json'), JSON.stringify({
    version: '2.0.0',
    plugins: ['devflow-core-skills'],
    scope: 'user',
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    features,
  }, null, 2));
}

/** A per-repo config. Its memory/learning keys are retired: no gate reads them. */
function writeRepoConfig(base: string, fields: Record<string, unknown>): void {
  fs.writeFileSync(path.join(base, '.devflow', 'config.json'), JSON.stringify(fields));
}

/** A user-scope manifest naming `provider` at features.tracker.provider. */
function seedTrackerProvider(home: string, provider: string, features: Record<string, unknown> = {}): void {
  writeManifest(home, { tracker: { provider }, ...features });
  // The sentinel devflow writes whenever the machine provider is not github —
  // the provider's NAME, which is what Section 3 reads; without it Section 3
  // stops at a shell builtin and the fixture would be inert.
  fs.writeFileSync(path.join(home, '.devflow', '.tracker.enabled'), `${provider}\n`);
}

/**
 * Hook environment: an explicit HOME on every invocation — the hooks resolve
 * user-scope state from `$HOME/.devflow` and nothing else (D-ONE-HOME).
 */
function hookEnv(home: string): NodeJS.ProcessEnv {
  return { ...process.env, HOME: home };
}

/**
 * Parse hook stdout into the additionalContext string.
 * Asserts structural validity before property access so test failures are
 * clear rather than runtime TypeErrors on undefined properties.
 */
function parseHookOutput(rawOutput: string): string {
  const parsed: unknown = JSON.parse(rawOutput);
  expect(parsed).toBeTypeOf('object');
  expect(parsed).not.toBeNull();
  const envelope = parsed as Record<string, unknown>;
  expect(envelope.hookSpecificOutput).toBeTypeOf('object');
  const hookOutput = envelope.hookSpecificOutput as Record<string, unknown>;
  expect(hookOutput.additionalContext).toBeTypeOf('string');
  return hookOutput.additionalContext as string;
}

describe('config guard: session-start-context', { timeout: HOOK_RUN_ALLOWANCE_MS + NODE_EXEC_STALL_MS }, () => {
  const HOOK = path.join(HOOKS_DIR, 'session-start-context');
  let tmpDir: string;
  let tmpHome: string;

  beforeEach(() => { tmpDir = mkTmpDir(); tmpHome = mkTmpHome(); });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  /** Run the hook against the seeded temp HOME. Never the developer's own. */
  function runContextHook(input: string, home: string = tmpHome): string {
    return execSync(`bash "${HOOK}"`, {
      input,
      // Never the inherited cwd (the developer's repo): the empty-CWD row relies on
      // the hook's guard alone, and a regression there would resolve this directory.
      cwd: tmpDir, timeout: HOOK_RUN_ALLOWANCE_MS + NODE_EXEC_STALL_MS,
      env: { ...hookEnv(home), CLAUDE_CONFIG_DIR: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    }).toString().trim();
  }

  it('script exists and passes bash -n', () => {
    expect(fs.existsSync(HOOK)).toBe(true);
    expect(() => {
      execSync(`bash -n "${HOOK}"`, { stdio: 'pipe', timeout: HOOK_RUN_ALLOWANCE_MS });
    }).not.toThrow();
  });

  it('is executable', () => {
    const stat = fs.statSync(HOOK);
    // Owner execute bit (0o100)
    expect(stat.mode & 0o100).toBeTruthy();
  });

  it('outputs nothing when CWD is empty', () => {
    const input = JSON.stringify({ cwd: '', session_id: 'test' });
    expect(runContextHook(input)).toBe('');
  });

  it('starts context with the decisions and pitfalls summaries when only the rendered ledger exists', () => {
    mkCurationDir(tmpDir);
    const ledgerDir = path.join(tmpDir, '.devflow', 'curation');
    fs.writeFileSync(path.join(ledgerDir, 'decisions.md'), '<!-- TL;DR: 2 decisions -->\n# Decisions\n');
    fs.writeFileSync(path.join(ledgerDir, 'pitfalls.md'), '<!-- TL;DR: 1 pitfall -->\n# Pitfalls\n');

    const additionalContext = parseHookOutput(runContextHook(sessionInput(tmpDir)));

    expect(additionalContext).toMatch(/^--- PROJECT DECISIONS \(TL;DR\) ---\n2 decisions\n1 pitfall/);
  });

  it('omits the decisions section when the ledger folder is empty', () => {
    mkCurationDir(tmpDir);
    expect(runContextHook(sessionInput(tmpDir))).not.toContain('PROJECT DECISIONS');
  });

  it('skips decisions TL;DR when curation is switched off machine-wide', () => {
    mkCurationDir(tmpDir);
    const decisionsDir = path.join(tmpDir, '.devflow', 'curation');
    fs.writeFileSync(path.join(decisionsDir, 'decisions.md'), '<!-- TL;DR: 1 decisions. Key: ADR-001 -->\n# Decisions\n');
    writeManifest(tmpHome, { learning: false });
    // No output (nothing else to inject in this minimal test)
    expect(runContextHook(sessionInput(tmpDir))).toBe('');
  });

  it('a stale repo config with the legacy learning key false does not skip the decisions TL;DR', () => {
    mkCurationDir(tmpDir);
    fs.writeFileSync(
      path.join(tmpDir, '.devflow', 'curation', 'decisions.md'),
      '<!-- TL;DR: 1 decisions. Key: ADR-001 -->\n# Decisions\n',
    );
    writeRepoConfig(tmpDir, { learning: false });
    writeManifest(tmpHome, { learning: true });
    expect(parseHookOutput(runContextHook(sessionInput(tmpDir)))).toContain('PROJECT DECISIONS');
  });

  // ─── AC-3.22 — the developer's real $HOME never decides these assertions ───
  //
  // Both emptiness assertions above ran with NO `env`, so they inherited the
  // developer's real HOME. Since Section 3 reads user-scope tracker state out of
  // `$HOME/.devflow`, a maintainer who ran `devflow --tracker jira`
  // on their own machine turned both of them red locally while CI — whose HOME has
  // no devflow install — stayed green. The temp HOME above is the fix; the two
  // cases below are what keeps it honest.

  it('AC-3.22: the curation-off emptiness assertion survives a HOME with provider jira', () => {
    // The seeded HOME is the hostile one: manifest provider jira AND the presence
    // sentinel, i.e. exactly the machine state that used to break this file.
    // The curation switch rides in the same manifest (here as its pre-rename
    // `learning` key) — it is the machine-wide switch.
    seedTrackerProvider(tmpHome, 'jira', { learning: false });
    mkCurationDir(tmpDir);
    fs.writeFileSync(
      path.join(tmpDir, '.devflow', 'curation', 'decisions.md'),
      '<!-- TL;DR: 1 decisions. Key: ADR-001 -->\n# Decisions\n',
    );
    // The SessionStart event these guards send carries no `source`, and Section 3
    // emits only on startup/clear — so the output is empty for a reason that does
    // not depend on which HOME is in play.
    expect(runContextHook(sessionInput(tmpDir))).toBe('');
  });

  it('AC-3.22: two temp HOMEs produce identical output, and the seeded one is not inert', () => {
    const otherHome = mkTmpHome();
    try {
      seedTrackerProvider(tmpHome, 'jira');
      seedSetupAgent(path.join(tmpHome, '.claude'));
      mkCurationDir(tmpDir);
      // Section 3 is gated on the project root being inside a repository: the
      // `.git` marker mkTmpDir() seeds satisfies df_has_git_marker's `-e` walk
      // without being a repository to `git rev-parse`.

      // (a) Identical output across a bare HOME and a tracker-configured one.
      const bare = runContextHook(sessionInput(tmpDir), otherHome);
      const seeded = runContextHook(sessionInput(tmpDir), tmpHome);
      expect(bare).toBe('');
      expect(seeded).toBe(bare);

      // (b) Non-vacuity: the seeded HOME really is reachable. With `source:
      // startup` the two HOMEs diverge, so (a) is a property of the source gate
      // rather than a fixture the hook never looked at.
      const startup = sessionInput(tmpDir, { source: 'startup' });
      expect(runContextHook(startup, otherHome)).toBe('');
      const withTracker = runContextHook(startup, tmpHome);
      expect(parseHookOutput(withTracker)).toContain('--- TRACKER SETUP ---');
    } finally {
      fs.rmSync(otherHome, { recursive: true, force: true });
    }
  });

  it('session-start-context does not output LEARNED BEHAVIORS (the old pipeline is removed)', () => {
    // Section 1.75 removed — LEARNED BEHAVIORS must never appear
    mkCurationDir(tmpDir);
    // Create an old learning log that would have triggered the old section
    const curationDir = path.join(tmpDir, '.devflow', 'curation');
    fs.mkdirSync(curationDir, { recursive: true });
    const logPath = path.join(curationDir, 'learning-log.jsonl');
    fs.writeFileSync(logPath, JSON.stringify({
      id: 'obs_abc123', type: 'workflow', status: 'created',
      artifact_path: '/.claude/commands/self-learning/deploy-flow.md', confidence: 0.95,
      last_seen: new Date().toISOString(),
    }) + '\n');
    const output = runContextHook(sessionInput(tmpDir));
    // LEARNED BEHAVIORS section must never appear (AC-F1)
    if (output.length > 0) {
      const additionalContext = parseHookOutput(output);
      expect(additionalContext).not.toContain('LEARNED BEHAVIORS');
    }
    // Empty output is also acceptable — hook correctly skips section
  });

});

// ─── Part A: Hook registration utilities ────────────────────────────────────

describe('context hook registration', () => {
  it('addContextHook adds session-start-context to SessionStart', async () => {
    const { addContextHook } = await import('../src/cli/commands/init.js');
    const result = addContextHook('{}', '/home/user/.devflow');
    const settings = JSON.parse(result);
    expect(settings.hooks?.SessionStart).toBeDefined();
    const hookPresent = settings.hooks.SessionStart.some(
      (m: { hooks: { command: string }[] }) =>
        m.hooks.some((h: { command: string }) => h.command.includes('session-start-context')),
    );
    expect(hookPresent).toBe(true);
  });

  it('removeContextHook removes session-start-context from settings', async () => {
    const { addContextHook, removeContextHook } = await import('../src/cli/commands/init.js');
    const withHook = addContextHook('{}', '/home/user/.devflow');
    const removed = removeContextHook(withHook);
    const settings = JSON.parse(removed);
    const hookPresent = settings.hooks?.SessionStart?.some(
      (m: { hooks: { command: string }[] }) =>
        m.hooks.some((h: { command: string }) => h.command.includes('session-start-context')),
    ) ?? false;
    expect(hookPresent).toBe(false);
  });

  it('hasContextHook returns true when hook registered', async () => {
    const { addContextHook, hasContextHook } = await import('../src/cli/commands/init.js');
    const withHook = addContextHook('{}', '/home/user/.devflow');
    expect(hasContextHook(withHook)).toBe(true);
  });

  it('hasContextHook returns false when hook absent', async () => {
    const { hasContextHook } = await import('../src/cli/commands/init.js');
    expect(hasContextHook('{}')).toBe(false);
  });

  it('addContextHook is idempotent', async () => {
    const { addContextHook } = await import('../src/cli/commands/init.js');
    const first = addContextHook('{}', '/home/user/.devflow');
    const second = addContextHook(first, '/home/user/.devflow');
    expect(second).toBe(first);
  });

  it('removeContextHook preserves other SessionStart hooks', async () => {
    const { addContextHook, removeContextHook } = await import('../src/cli/commands/init.js');
    const input = JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-start-memory' }] }],
      },
    });
    const withContext = addContextHook(input, '/home/user/.devflow');
    const removed = removeContextHook(withContext);
    const settings = JSON.parse(removed);
    expect(settings.hooks?.SessionStart).toHaveLength(1);
    expect(settings.hooks.SessionStart[0].hooks[0].command).toContain('session-start-memory');
  });
});

// ─── Part A: dream hook upgrade cleanup (spawn-dream-worker) ────────────────
//
// The spawn-dream-worker SessionStart hook belonged to the retired detached
// dream worker. removeDreamHook/hasDreamHook exist for upgrade cleanup only:
// init and uninstall strip any stale entry left by a prior install.

describe('dream hook upgrade cleanup', () => {
  const SETTINGS_WITH_DREAM_HOOK = JSON.stringify({
    hooks: {
      SessionStart: [
        { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-start-memory' }] },
        { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-start-context' }] },
        { hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook spawn-dream-worker', timeout: 10 }] },
      ],
    },
  });

  it('removeDreamHook removes a stale spawn-dream-worker entry from settings', async () => {
    const { removeDreamHook } = await import('../src/cli/commands/init.js');
    const removed = removeDreamHook(SETTINGS_WITH_DREAM_HOOK);
    const settings = JSON.parse(removed);
    const hookPresent = settings.hooks?.SessionStart?.some(
      (m: { hooks: { command: string }[] }) =>
        m.hooks.some((h: { command: string }) => h.command.includes('spawn-dream-worker')),
    ) ?? false;
    expect(hookPresent).toBe(false);
  });

  it('removeDreamHook preserves other SessionStart hooks (session-start-memory, session-start-context)', async () => {
    const { removeDreamHook } = await import('../src/cli/commands/init.js');
    const removed = removeDreamHook(SETTINGS_WITH_DREAM_HOOK);
    const settings = JSON.parse(removed);
    expect(settings.hooks?.SessionStart).toHaveLength(2);
    const commands = settings.hooks.SessionStart.map((m: { hooks: { command: string }[] }) => m.hooks[0].command);
    expect(commands.some((c: string) => c.includes('session-start-memory'))).toBe(true);
    expect(commands.some((c: string) => c.includes('session-start-context'))).toBe(true);
  });

  it('removeDreamHook returns settings unchanged when no stale entry exists', async () => {
    const { removeDreamHook } = await import('../src/cli/commands/init.js');
    const input = JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: '/path/.devflow/scripts/hooks/run-hook session-start-context' }] }],
      },
    });
    expect(removeDreamHook(input)).toBe(input);
    expect(removeDreamHook('{}')).toBe('{}');
  });

  it('hasDreamHook detects a stale entry and its absence', async () => {
    const { hasDreamHook } = await import('../src/cli/commands/init.js');
    expect(hasDreamHook(SETTINGS_WITH_DREAM_HOOK)).toBe(true);
    expect(hasDreamHook('{}')).toBe(false);
  });
});

// ─── D-EXACT-HOOK-OWNER: context and dream hooks are matched exactly (#391) ──
//
// A hook is devflow's only when its command ends in
// `/scripts/hooks/run-hook <marker>` under any directory. A user's hook that
// merely contains the marker word is theirs, and removal takes devflow's single
// hook out of a shared matcher group, keeping the siblings in order.

describe('context and dream hook ownership is exact (#391)', () => {
  const DEVFLOW = '/home/user/.devflow';
  const run = (marker: string) => `${DEVFLOW}/scripts/hooks/run-hook ${marker}`;
  /** A user group whose every hook mentions a marker word; none is devflow's. */
  const USER_GROUP = { matcher: 'startup', hooks: [
    { type: 'command', command: '~/bin/session-start-context.sh', timeout: 3 },
    { type: 'command', command: 'echo spawn-dream-worker session-start-context' },
    { type: 'command', command: '/opt/tools/run-hook session-start-context' },
    { type: 'command', command: '/opt/tools/run-hook spawn-dream-worker' },
  ] };
  const userSettings = (): string => JSON.stringify({ hooks: { SessionStart: [USER_GROUP] } }, null, 2) + '\n';

  it('user hooks that contain a marker word are neither the context nor the dream hook', async () => {
    const { hasContextHook, hasDreamHook } = await import('../src/cli/commands/init.js');
    expect(hasContextHook(userSettings())).toBe(false);
    expect(hasDreamHook(userSettings())).toBe(false);
  });

  it('remove on settings holding only the user group is a byte-identical no-op', async () => {
    const { removeContextHook, removeDreamHook } = await import('../src/cli/commands/init.js');
    const input = userSettings();
    expect(removeContextHook(input)).toBe(input);
    expect(removeDreamHook(input)).toBe(input);
  });

  it('add registers the context hook after the byte-identical user group; init (remove-then-add) and uninstall keep it', async () => {
    const { addContextHook, removeContextHook } = await import('../src/cli/commands/init.js');
    const on = addContextHook(userSettings(), DEVFLOW);
    const session = JSON.parse(on).hooks.SessionStart;
    expect(session).toEqual([USER_GROUP, { hooks: [{ type: 'command', command: run('session-start-context'), timeout: 10 }] }]);

    expect(addContextHook(removeContextHook(on), DEVFLOW), 're-init changes nothing').toBe(on);
    expect(removeContextHook(on)).toBe(userSettings());
  });

  it('removes only devflow\'s hook from a shared group and keeps the siblings in order', async () => {
    const { removeContextHook, removeDreamHook } = await import('../src/cli/commands/init.js');
    const input = JSON.stringify({ hooks: { SessionStart: [{ hooks: [
      { type: 'command', command: 'say hello' },
      { type: 'command', command: run('session-start-context'), timeout: 10 },
      { type: 'command', command: run('spawn-dream-worker'), timeout: 10 },
      { type: 'command', command: 'say ready' },
    ] }] } });

    const settings = JSON.parse(removeDreamHook(removeContextHook(input)));

    expect(settings.hooks.SessionStart).toEqual([{ hooks: [
      { type: 'command', command: 'say hello' },
      { type: 'command', command: 'say ready' },
    ] }]);
  });

  it.each([
    ['another directory', '/srv/old/.devflow/scripts/hooks/run-hook'],
    ['a Windows path', 'C:\\Users\\u\\.devflow\\scripts\\hooks\\run-hook'],
  ])('still recognises and removes devflow\'s hooks registered under %s', async (_label, runHook) => {
    const { hasContextHook, removeContextHook, hasDreamHook, removeDreamHook } = await import('../src/cli/commands/init.js');
    const input = JSON.stringify({ hooks: { SessionStart: [
      { hooks: [{ type: 'command', command: `${runHook} session-start-context` }] },
      { hooks: [{ type: 'command', command: `${runHook} spawn-dream-worker` }] },
    ] } });
    expect(hasContextHook(input)).toBe(true);
    expect(hasDreamHook(input)).toBe(true);
    expect(JSON.parse(removeDreamHook(removeContextHook(input))).hooks).toBeUndefined();
  });
});

// ─── Part F: DEVFLOW_BG_UPDATER re-entrancy guards (AC-F14) ─────────────────
//
// A background session gets no context or project scaffold. The capture hooks
// have equivalent guards. Session start drains stdin before it exits.

describe('re-entrancy guard: session-start-context DEVFLOW_BG_UPDATER', () => {
  const HOOK = path.join(HOOKS_DIR, 'session-start-context');
  let tmpDir: string;

  let home: string;
  beforeEach(() => { tmpDir = mkTmpDir(); home = mkTmpHome(); });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  function backgroundContext(input: string): string {
    return execSync(`bash "${HOOK}"`, {
      cwd: tmpDir, env: { ...hookEnv(home), DEVFLOW_BG_UPDATER: '1' }, input,
      timeout: HOOK_RUN_ALLOWANCE_MS, stdio: ['pipe', 'pipe', 'pipe'],
    }).toString().trim();
  }

  it('outputs nothing when DEVFLOW_BG_UPDATER=1, even with a decisions TL;DR present', () => {
    mkCurationDir(tmpDir);
    const decisionsDir = path.join(tmpDir, '.devflow', 'curation');
    fs.mkdirSync(decisionsDir, { recursive: true });
    fs.writeFileSync(path.join(decisionsDir, 'decisions.md'), '<!-- TL;DR: 1 decisions. Key: ADR-001 -->\n# Decisions\n');
    const input = sessionInput(tmpDir);
    const output = backgroundContext(input);
    expect(output).toBe('');
  });

  it('DEVFLOW_BG_UPDATER=1 makes zero filesystem writes (no .gitignore/.devflow scaffolding)', () => {
    // A fresh tmpDir with no .devflow/ at all — the guard must fire before
    // ensure-root-gitignore or any other write-side-effect runs.
    const input = sessionInput(tmpDir);
    backgroundContext(input);
    expect(fs.existsSync(path.join(tmpDir, '.devflow'))).toBe(false);
  });
});


describe('retired hook registrations', () => {
  const cases = [
    ['UserPromptSubmit', ['prompt-capture-memory', 'sidecar-dispatch', 'dream-dispatch', 'preamble', 'ambient-prompt']],
    ['Stop', ['memory-worker', 'stop-update-memory', 'stop-update-learning', 'sidecar-capture', 'dream-capture']],
    ['SessionStart', ['session-start-memory', 'session-start-orchestrator', 'session-start-classification']],
    ['PreCompact', ['pre-compact-memory']],
    ['SessionEnd', ['session-end-learning', 'session-end-decisions', 'session-end-knowledge-refresh', 'sidecar-evaluate', 'dream-evaluate']],
  ] as const;
  const hook = (command: string) => ({ type: 'command', command });

  it.each(cases)('%s drops exact markers and keeps user hooks in order', (event, markers) => {
    const user = markers.map(marker => hook(`echo ${marker}`));
    const live = hook('/custom/scripts/hooks/run-hook session-start-context');
    const retired = markers.map(marker => hook(`/custom/scripts/hooks/run-hook ${marker}`));
    const settings = { env: { USER_OPTION: 'on' }, hooks: {
      [event]: [{ matcher: '*', hooks: [live, ...retired, ...user] }],
    } };
    const cleaned = removeRetiredHooks(JSON.stringify(settings));
    expect(JSON.parse(cleaned)).toEqual({ ...settings, hooks: {
      [event]: [{ matcher: '*', hooks: [live, ...user] }],
    } });
    expect(removeRetiredHooks(cleaned)).toBe(cleaned);
    expect(JSON.parse(removeRetiredHooks(JSON.stringify({ hooks: { [event]: [{ hooks: retired }] } })))).toEqual({});
  });

  it('leaves a user-only file byte-identical', () => {
    const original = JSON.stringify({ hooks: { Stop: [{ hooks: [hook('/opt/tools/run-hook memory-worker')] }] } });
    expect(removeRetiredHooks(original)).toBe(original);
  });
});
