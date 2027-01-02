import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync, type ExecFileOptions } from 'node:child_process';
import { sandboxEnv } from './helpers.js';
import { render } from '../src/hud/render.js';
import {
  HUD_COMPONENTS,
  getConfigPath,
  loadConfig,
  resolveComponents,
} from '../src/hud/config.js';
import { stripAnsi } from '../src/hud/colors.js';
import { REFRESH_VERSION_ARG, refreshLatestVersion } from '../src/hud/components/version-badge.js';
import type { GatherContext, HudConfig, ComponentId, StdinData } from '../src/hud/types.js';

// The version badge asks npm for the latest devflow-kit version. Every npm call gets this
// fixed answer, so a new release on the registry can not change the rendered output.
// The default is older than any checkout, so the badge stays hidden unless a test sets it.
const { DEFAULT_NPM_LATEST, npmLatest, npmCalls, npmUserConfigs } = vi.hoisted(() => {
  const version = '0.0.0';
  return {
    DEFAULT_NPM_LATEST: version, npmLatest: { version } as { version: string | null },
    npmCalls: [] as unknown[][], npmUserConfigs: [] as Array<string | undefined>,
  };
});

/** The processes that a draw starts and does not wait for. None of them runs. */
const spawned = vi.hoisted((): string[][] => []);

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const execFile = (file: string, ...rest: unknown[]): unknown => {
    const callback = rest[rest.length - 1];
    if (file === 'npm' || /(?:^|[\\/])(?:npm\.cmd|cmd\.exe)$/i.test(file)) {
      npmCalls.push([file, ...rest.slice(0, -1)]);
      const options = rest[1] as ExecFileOptions | undefined;
      npmUserConfigs.push((options?.env ?? process.env).NPM_CONFIG_USERCONFIG);
      const failure = npmLatest.version === null ? new Error('no registry') : null;
      if (typeof callback === 'function') callback(failure, JSON.stringify(npmLatest.version), '');
      return undefined;
    }
    return (actual.execFile as (...args: unknown[]) => unknown)(file, ...rest);
  };
  const spawn = (_file: string, args: string[]): unknown => {
    spawned.push(args.slice(1));
    return { on: () => undefined, unref: () => undefined };
  };
  return { ...actual, execFile, spawn };
});

afterEach(() => {
  npmLatest.version = DEFAULT_NPM_LATEST;
  npmCalls.length = 0;
  npmUserConfigs.length = 0;
  spawned.length = 0;
});

function makeCtx(
  overrides: Partial<GatherContext> & { config?: Partial<HudConfig> & { components?: ComponentId[] } } = {},
): GatherContext {
  const { config: configOverride, ...rest } = overrides;
  return {
    stdin: {
      cwd: '/home/user/project',
      model: { display_name: 'Claude Opus 4' },
      context_window: {
        context_window_size: 200000,
        current_usage: { input_tokens: 40000 },
      },
    },
    git: {
      branch: 'feat/test',
      dirty: false,
      staged: false,
      ahead: 2,
      behind: 0,
      filesChanged: 3,
      additions: 50,
      deletions: 10,
      lastTag: null,
      commitsSinceTag: 0,
      worktreeCount: 1,
      timedOut: false,
    },
    transcript: null,
    usage: null,
    codexUsage: null,
    configCounts: null,
    curationCounts: null,
    costHistory: null,
    config: {
      enabled: true,
      detail: false,
      forecast: false,
      components: [...HUD_COMPONENTS],
      ...configOverride,
    },
    devflowDir: '/test/.devflow',
    sessionStartTime: null,
    terminalWidth: 120,
    ...rest,
  };
}

describe('render', () => {
  it('all components produces three lines', async () => {
    const ctx = makeCtx();
    const output = await render(ctx);
    const lines = output.split('\n').filter((l) => l.length > 0);

    // Line 1: git, Line 2: context, Line 3: model
    expect(lines).toHaveLength(3);
    const raw = stripAnsi(output);
    expect(raw).toContain('project');
    expect(raw).toContain('feat/test');
    expect(raw).toContain('Opus 4 [200k]');
    expect(raw).toContain('Context ██░░░░░░ 40k / 200k');
  });

  it('includes provider problems on the capacity line at narrow terminal widths', async () => {
    const now = Date.now();
    const output = await render(makeCtx({
      terminalWidth: 90,
      providerState: { now, snapshot: {
        schema: 1, checkStatus: 'ok', resultAt: now, pendingSince: null,
        providers: [
          { id: 'codex', active: true, state: 'signed_in', expiresAt: null, renewable: false },
          { id: 'kimi', active: true, state: 'signed_out', expiresAt: null, renewable: false },
        ],
      } },
    }));
    const line = stripAnsi(output).split('\n').find(entry => entry.includes('Context'));
    expect(line).toMatch(/ · Providers: Kimi signed out$/);
  });

  it('uses dot separator between components', async () => {
    const ctx = makeCtx();
    const output = await render(ctx);
    const raw = stripAnsi(output);
    expect(raw).toContain('\u00B7');
  });

  it('shows usage quota when available', async () => {
    const ctx = makeCtx({
      usage: { fiveHourPercent: 30, sevenDayPercent: null, fiveHourResetsAt: null, sevenDayResetsAt: null },
    });
    const output = await render(ctx);
    const lines = output.split('\n').filter((l) => l.length > 0);

    expect(lines).toHaveLength(3);
    const raw = stripAnsi(output);
    expect(raw).toContain('5h');
    expect(raw).toContain('30%');
  });

  it('puts Codex quota on the capacity line right after the Claude quota', async () => {
    const ctx = makeCtx({
      usage: { fiveHourPercent: 30, sevenDayPercent: null, fiveHourResetsAt: null, sevenDayResetsAt: null },
      codexUsage: {
        windows: [{ minutes: 10080, usedPercent: 12, resetsAt: Math.floor(Date.now() / 1000) + 86400 + 30 }],
        limitReached: null,
        observedAt: Date.now(),
      },
      transcript: { todos: { completed: 1, total: 2 }, skills: [] },
    });
    const output = await render(ctx);
    const lines = output.split('\n').map((l) => stripAnsi(l));

    expect(lines).toHaveLength(3);
    const capacityLine = lines.find((l) => l.includes('Context'));
    expect(capacityLine).toMatch(/5h .{8} 30% \u00B7 Codex 7d .{8} 12% \(1d\) \u00B7 1\/2 todos$/);
  });

  it('keeps the Claude capacity line and session cost when Codex data is absent', async () => {
    const ctx = makeCtx({
      stdin: {
        model: { display_name: 'Claude Opus 4' },
        context_window: { context_window_size: 200000, used_percentage: 20 },
        cost: { total_cost_usd: 1.25 },
      },
      usage: { fiveHourPercent: 30, sevenDayPercent: 60, fiveHourResetsAt: null, sevenDayResetsAt: null },
      codexUsage: null,
    });
    const lines = stripAnsi(await render(ctx)).split('\n');

    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(/^Context .{8} 20% · 5h .{8} 30% · 7d .{8} 60%$/);
    expect(lines[2]).toBe('Opus 4 [200k] · $1.25');
    expect(lines.join('\n')).not.toContain('Codex');
  });

  it('renders todos at the end of the capacity line', async () => {
    const ctx = makeCtx({
      sessionStartTime: Date.now() - 5 * 60 * 1000,
      usage: { fiveHourPercent: 20, sevenDayPercent: null, fiveHourResetsAt: null, sevenDayResetsAt: null },
      transcript: {
        todos: { completed: 2, total: 4 },
        skills: [],
      },
      configCounts: {
        claudeMdFiles: 2,
        rules: 3,
        mcpServers: 1,
        hooks: 4,
      },
    });
    const output = await render(ctx);
    const lines = output.split('\n').map((l) => stripAnsi(l));

    expect(lines).toHaveLength(3);
    const capacityLine = lines.find((l) => l.includes('Context'));
    expect(capacityLine).toBeDefined();
    expect(capacityLine).toContain('5h');
    expect(capacityLine!.endsWith('2/4 todos')).toBe(true);
    const raw = stripAnsi(output);
    expect(raw).toContain('2 CLAUDE.md');
    expect(raw).toContain('3 rules');
    expect(raw).toContain('1 MCPs');
    expect(raw).toContain('4 hooks');
  });

  it('components that return null are excluded', async () => {
    const ctx = makeCtx({
      stdin: {},
      git: null,
    });
    const output = await render(ctx);

    expect(output).toBe('');
  });

  it('handles subset of components', async () => {
    const ctx = makeCtx({
      config: { enabled: true, detail: false, forecast: false, components: ['directory', 'model'] },
    });
    const output = await render(ctx);
    const raw = stripAnsi(output);

    expect(raw).toContain('project');
    expect(raw).toContain('Opus 4 [200k]');
    // Should not contain git info
    expect(raw).not.toContain('feat/test');
  });

  it('emits no blank lines between groups', async () => {
    const ctx = makeCtx({
      sessionStartTime: Date.now() - 5 * 60 * 1000,
      usage: { fiveHourPercent: 20, sevenDayPercent: null, fiveHourResetsAt: null, sevenDayResetsAt: null },
      transcript: {
        todos: { completed: 1, total: 3 },
        skills: [],
      },
      curationCounts: { decisions: 3, pitfalls: 1 },
    });
    const output = await render(ctx);
    const lines = output.split('\n');

    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.every((l) => l.length > 0)).toBe(true);
    expect(stripAnsi(lines[lines.length - 1])).toBe('Curation: 3 decisions, 1 pitfall');
  });
});

describe('week forecast on the capacity line', () => {
  const nowMs = Date.parse('2026-11-23T12:00:00Z');
  const resetIn = (hours: number) => nowMs / 1000 + hours * 3600;
  const week = (percent: unknown, reset: unknown = resetIn(84)) => ({
    rate_limits: { seven_day: { used_percentage: percent, resets_at: reset } },
  });

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(nowMs);
  });
  afterEach(() => vi.restoreAllMocks());

  function renderWeek(forecast: boolean, stdin: unknown, percent = 40, reset = resetIn(84)) {
    const config: HudConfig = { enabled: true, detail: false, forecast };
    return render(makeCtx({
      stdin: stdin as StdinData,
      config: { ...config, components: resolveComponents(config) },
      usage: { fiveHourPercent: 30, sevenDayPercent: percent, fiveHourResetsAt: null, sevenDayResetsAt: reset },
      codexUsage: {
        windows: [{ minutes: 10080, usedPercent: 12, resetsAt: resetIn(24) }],
        limitReached: null,
        observedAt: nowMs,
      },
    }));
  }

  it('keeps the pre-forecast capacity line byte for byte when off', async () => {
    const line = (await renderWeek(false, week(40))).split('\n')[1];

    expect(line).toBe(
      '\x1b[2m5h \x1b[0m\x1b[32m██\x1b[0m\x1b[2m░░░░░░\x1b[0m \x1b[32m30%\x1b[0m' +
      '\x1b[2m · \x1b[0m\x1b[2m7d \x1b[0m\x1b[32m███\x1b[0m\x1b[2m░░░░░\x1b[0m \x1b[32m40%\x1b[0m\x1b[2m (3d 12h)\x1b[0m' +
      '\x1b[2m · \x1b[0m\x1b[2mCodex \x1b[0m\x1b[2m7d \x1b[0m\x1b[32m█\x1b[0m\x1b[2m░░░░░░░\x1b[0m \x1b[32m12%\x1b[0m\x1b[2m (1d)\x1b[0m',
    );
  });

  it.each([
    [40, 84, '→ 80% by reset'],
    [70, 84, '→ 140% by reset, runs out in 1d 12h'],
    [99, 162, '→ >999% by reset, runs out in 3m'],
    [100, 84, '→ 200% by reset'],
    [0, 84, '→ 0% by reset'],
  ] as const)('adds a dim forecast after 7d and keeps each quota at %s%% used', async (percent, hours, text) => {
    const reset = resetIn(hours);
    const line = (await renderWeek(true, week(percent, reset), percent, reset)).split('\n')[1] ?? '';

    expect(stripAnsi(line).split(' · ')).toEqual([
      expect.stringMatching(/^5h .{8} 30%$/),
      expect.stringMatching(new RegExp(`^7d .{8} ${percent}% \\(`)),
      text,
      expect.stringMatching(/^Codex 7d .{8} 12% \(1d\)$/),
    ]);
    expect(line).toContain(`\x1b[2m${text}\x1b[0m`);
  });

  it.each([
    ['no rate_limits', {}],
    ['no seven_day', { rate_limits: {} }],
    ['a null seven_day', { rate_limits: { seven_day: null } }],
    ['a string seven_day', { rate_limits: { seven_day: '40' } }],
    ['an array seven_day', { rate_limits: { seven_day: [] } }],
    ['a string percent', week('40')],
    ['NaN percent', week(NaN)],
    ['negative percent', week(-1)],
    ['percent above 100', week(101)],
    ['no reset', { rate_limits: { seven_day: { used_percentage: 40 } } }],
    ['a string reset', week(40, String(resetIn(84)))],
    ['a reset at now', week(40, resetIn(0))],
    ['a past reset', week(40, resetIn(-1))],
    ['a reset more than 8 days away', week(40, resetIn(8 * 24) + 1)],
    ['a reset in milliseconds', week(40, resetIn(84) * 1000)],
    ['only 5 hours elapsed', week(40, resetIn(163))],
  ] as const)('keeps the output byte-identical to off with %s', async (_label, stdin) => {
    // The forecast must not fall back to the gathered quota when raw stdin is invalid.
    const off = await renderWeek(false, stdin);

    expect(off).toContain('Codex');
    expect(await renderWeek(true, stdin)).toBe(off);
  });
});

describe('provider quota lines', () => {
  const now = Date.parse('2026-11-23T12:00:00Z');
  const base = makeCtx({
    config: {
      enabled: true, detail: false, forecast: false,
      components: resolveComponents({ enabled: true, detail: false, forecast: false }),
    },
    stdin: { model: { display_name: 'Claude Opus 4' } },
    usage: { fiveHourPercent: 30, sevenDayPercent: 40, fiveHourResetsAt: null, sevenDayResetsAt: now / 1000 + 84 * 3600 },
    codexUsage: {
      windows: [{ minutes: 10080, usedPercent: 12, resetsAt: now / 1000 + 86400 }],
      limitReached: null,
      observedAt: now,
    },
  });

  beforeEach(() => vi.spyOn(Date, 'now').mockReturnValue(now));
  afterEach(() => vi.restoreAllMocks());

  it('places each quota on its own line after the unchanged capacity line', async () => {
    const resetsAt = now / 1000 + 3600;
    const lines = (await render({
      ...base,
      providerLimits: [
        { id: 'kimi', observedAt: now, windows: [{ kind: 'month', pool: 'main', usedPercent: 50, resetsAt, limited: false }] },
        { id: 'gemini', observedAt: now, windows: [{ kind: 'five_hour', pool: 'gemini', usedPercent: 25, resetsAt, limited: false }] },
      ],
    })).split('\n');
    const baseline = (await render(base)).split('\n');

    expect(lines[1]).toBe(
      '\x1b[2m5h \x1b[0m\x1b[32m██\x1b[0m\x1b[2m░░░░░░\x1b[0m \x1b[32m30%\x1b[0m' +
      '\x1b[2m · \x1b[0m\x1b[2m7d \x1b[0m\x1b[32m███\x1b[0m\x1b[2m░░░░░\x1b[0m \x1b[32m40%\x1b[0m\x1b[2m (3d 12h)\x1b[0m' +
      '\x1b[2m · \x1b[0m\x1b[2mCodex \x1b[0m\x1b[2m7d \x1b[0m\x1b[32m█\x1b[0m\x1b[2m░░░░░░░\x1b[0m \x1b[32m12%\x1b[0m\x1b[2m (1d)\x1b[0m',
    );
    expect(lines.slice(2, 4).map(stripAnsi)).toEqual([
      'Gemini 5h ██░░░░░░ 25% (1h)',
      'Kimi 1mo ████░░░░ 50% (1h)',
    ]);
    expect([lines[0], lines[1], ...lines.slice(4)]).toEqual(baseline);
  });

  it('adds no line when there are no provider limits', async () => {
    const baseline = await render(base);

    expect(baseline.split('\n')).toHaveLength(3);
    expect(await render({ ...base, providerLimits: [] })).toBe(baseline);
  });

  it('enables limitQuota directly after codexQuota in the default list', () => {
    expect(HUD_COMPONENTS[HUD_COMPONENTS.indexOf('codexQuota') + 1]).toBe('limitQuota');
  });
});

describe('parts that are not ready (D-HUD-PART-LIMIT)', () => {
  it('names them at the end of the first line and keeps the rest', async () => {
    const lines = stripAnsi(await render(makeCtx({ git: null, notReady: ['git', 'quota'] }))).split('\n');
    expect(lines[0]).toBe('project \u00B7 not ready: git, quota');
    expect(lines.length).toBeGreaterThan(1);
  });

  it('is the whole line when nothing else shows', async () => {
    const config = { enabled: true, detail: false, forecast: false, components: ['gitBranch' as const] };
    expect(stripAnsi(await render(makeCtx({ git: null, notReady: ['git'], config })))).toBe('not ready: git');
  });
});

describe('version badge', () => {
  let home: string;
  let devflowDir: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-hud-badge-'));
    devflowDir = path.join(home, '.devflow');
    fs.mkdirSync(devflowDir);
    fs.writeFileSync(path.join(devflowDir, 'manifest.json'), JSON.stringify({ version: '3.0.0' }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(home, { recursive: true, force: true });
  });

  const renderBadge = () => render(makeCtx({
    devflowDir,
    config: { enabled: true, detail: false, forecast: false, components: ['versionBadge'] },
  }));

  it('shows the update badge when npm has a newer version than the install', async () => {
    npmLatest.version = '3.1.0';
    await refreshLatestVersion(devflowDir);

    expect(stripAnsi(await renderBadge())).toBe('\u2726 Devflow v3.1.0 \u00B7 update: npx devflow-kit@latest init');
  });

  it('checks for updates from the Windows system folder with the custom npm user config', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    vi.stubEnv('SystemRoot', 'C:/Windows');
    vi.stubEnv('NPM_CONFIG_USERCONFIG', 'custom.npmrc');
    npmLatest.version = '3.1.0';

    await refreshLatestVersion(devflowDir);

    expect(npmCalls).toEqual([[
      'C:\\Windows\\System32\\cmd.exe', ['/d', '/s', '/c', 'npm.cmd view devflow-kit version --json'],
      expect.objectContaining({ cwd: 'C:\\Windows\\System32', windowsHide: true, timeout: 5000, killSignal: 'SIGKILL' }),
    ]]);
    expect(npmUserConfigs).toEqual(['custom.npmrc']);
    expect(stripAnsi(await renderBadge())).toContain('Devflow v3.1.0');
  });

  it('checks for updates with npm directly outside Windows', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');

    await refreshLatestVersion(devflowDir);

    expect(npmCalls).toEqual([[
      'npm', ['view', 'devflow-kit', 'version', '--json'],
      { cwd: os.homedir(), timeout: 5000, killSignal: 'SIGKILL' },
    ]]);
  });

  it.each([undefined, 'C:Windows', '\\Windows', '\\\\server\\share', 'C:\\Win:dows'])(
    'keeps the known update when the Windows system folder is invalid (%j)', async (systemRoot) => {
      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
      npmLatest.version = '3.1.0';
      await refreshLatestVersion(devflowDir);
      npmCalls.length = 0;
      platform.mockReturnValue('win32');
      vi.stubEnv('SystemRoot', systemRoot);
      npmLatest.version = '3.2.0';

      await refreshLatestVersion(devflowDir);

      expect(npmCalls).toEqual([]);
      expect(stripAnsi(await renderBadge())).toContain('Devflow v3.1.0');
    },
  );

  it.runIf(process.platform === 'win32')('checks for updates with the custom npm user config', async () => {
    const bin = path.join(home, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'npm.cmd'), [
      '@echo off',
      'if not "%*"=="view devflow-kit version --json" exit /b 1',
      'if not "%NPM_CONFIG_USERCONFIG%"=="custom.npmrc" exit /b 1',
      'echo "3.1.0"',
      '',
    ].join('\r\n'));
    fs.writeFileSync(path.join(home, 'npm.cmd'), '@echo off\r\necho "3.2.0"\r\n');
    const entry = path.join(import.meta.dirname, '..', 'dist', 'hud', 'index.js');

    const result = spawnSync(process.execPath, [entry, REFRESH_VERSION_ARG], {
      cwd: home,
      env: sandboxEnv(home, { PATH: bin, npm_config_offline: 'true', NPM_CONFIG_USERCONFIG: 'custom.npmrc' }),
      encoding: 'utf-8',
      timeout: 15_000,
      killSignal: 'SIGKILL',
    });

    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    const cacheFile = path.join(devflowDir, 'cache', 'version-check.json');
    expect(fs.existsSync(cacheFile)).toBe(true);
    expect(JSON.parse(fs.readFileSync(cacheFile, 'utf-8'))).toMatchObject({ data: { latest: '3.1.0' } });
    expect(stripAnsi(await renderBadge())).toContain('Devflow v3.1.0');
  }, 20_000);

  it('shows no badge when the install is the latest version', async () => {
    npmLatest.version = '3.0.0';
    await refreshLatestVersion(devflowDir);

    expect(await renderBadge()).toBe('');
  });

  it('starts one check of its own process when a check is due, and draws without it', async () => {
    expect(await renderBadge()).toBe('');
    expect(await renderBadge()).toBe('');
    expect(spawned).toEqual([[REFRESH_VERSION_ARG]]);
  });

  it('starts no check for a day after a good one, and shows the known version after that', async () => {
    npmLatest.version = '3.1.0';
    await refreshLatestVersion(devflowDir);
    const clock = vi.spyOn(Date, 'now');
    const start = Date.now();
    try {
      clock.mockReturnValue(start + 23 * 3_600_000);
      expect(await renderBadge()).toContain('v3.1.0');
      expect(spawned).toEqual([]);
      clock.mockReturnValue(start + 25 * 3_600_000);
      expect(await renderBadge()).toContain('v3.1.0');
      expect(spawned).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('asks a registry that fails once an hour', async () => {
    npmLatest.version = null;
    const clock = vi.spyOn(Date, 'now');
    const start = Date.now();
    try {
      clock.mockReturnValue(start);
      await renderBadge();
      await refreshLatestVersion(devflowDir);
      clock.mockReturnValue(start + 59 * 60_000);
      await renderBadge();
      expect(spawned).toHaveLength(1);
      clock.mockReturnValue(start + 61 * 60_000);
      await renderBadge();
      expect(spawned).toHaveLength(2);
    } finally {
      clock.mockRestore();
    }
  });

  it('starts no check when the cache folder can not be written', async () => {
    fs.writeFileSync(path.join(devflowDir, 'cache'), 'a file in place of the folder');
    expect(await renderBadge()).toBe('');
    expect(spawned).toEqual([]);
  });
});

describe('config', () => {
  let tmpHome: string;

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-hud-config-'));
    vi.stubEnv('HOME', tmpHome);
    fs.mkdirSync(path.join(tmpHome, '.devflow'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('loadConfig returns defaults when no file exists', () => {
    expect(loadConfig()).toEqual({ enabled: true, detail: false, forecast: false });
  });

  it.each([
    ['{"forecast":true}', true],
    ['{"forecast":false}', false],
    ['{}', false],
    ['{"forecast":"true"}', false],
    ['{"forecast":1}', false],
    ['{"forecast":true', false],
  ] as const)('loads the forecast opt-in from %s as %s', (json, forecast) => {
    fs.writeFileSync(getConfigPath(), json);

    expect(loadConfig().forecast).toBe(forecast);
  });

  it('getConfigPath resolves under $HOME/.devflow and ignores an exported DEVFLOW_DIR (D-ONE-HOME, AC-10)', () => {
    const canary = fs.mkdtempSync(path.join(tmpHome, 'hud-config-canary-'));
    vi.stubEnv('DEVFLOW_DIR', canary);

    expect(getConfigPath()).toBe(path.join(tmpHome, '.devflow', 'hud.json'));
    loadConfig();
    expect(fs.readdirSync(canary)).toEqual([]);
  });

  it('resolveComponents returns the default components when forecast is off', () => {
    const config: HudConfig = { enabled: true, detail: false, forecast: false };
    expect(resolveComponents(config)).toEqual(HUD_COMPONENTS);
  });

  it('resolveComponents adds weekForecast when HUD and forecast are on', () => {
    const config: HudConfig = { enabled: true, detail: false, forecast: true };
    expect(resolveComponents(config)).toEqual([...HUD_COMPONENTS, 'weekForecast']);
  });

  it('resolveComponents returns only versionBadge when HUD is off even with forecast on', () => {
    const config: HudConfig = { enabled: false, detail: false, forecast: true };
    expect(resolveComponents(config)).toEqual(['versionBadge']);
  });

  it('shows providers by default and keeps session duration opt-in', () => {
    expect(HUD_COMPONENTS).toContain('providers');
    expect(HUD_COMPONENTS).not.toContain('sessionDuration');
  });

  it('HUD_COMPONENTS lists codexQuota right after usageQuota', () => {
    expect(HUD_COMPONENTS.indexOf('codexQuota')).toBe(HUD_COMPONENTS.indexOf('usageQuota') + 1);
  });
});
