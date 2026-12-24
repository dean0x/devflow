import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { GatherContext, GitStatus, StdinData, TranscriptData } from '../src/hud/types.js';
import { hudCacheDir, writeCache } from '../src/core/cache.js';

// Import components
import directory from '../src/hud/components/directory.js';
import gitBranch from '../src/hud/components/git-branch.js';
import gitAheadBehind from '../src/hud/components/git-ahead-behind.js';
import diffStats from '../src/hud/components/diff-stats.js';
import model from '../src/hud/components/model.js';
import contextUsage from '../src/hud/components/context-usage.js';
import { formatTokenCount } from '../src/hud/token-format.js';
import sessionDuration from '../src/hud/components/session-duration.js';
import usageQuota, { formatCountdown } from '../src/hud/components/usage-quota.js';
import weekForecast, { forecastPercentText, parseWeekPoint, weekForecastFrom } from '../src/hud/components/week-forecast.js';
import codexQuota from '../src/hud/components/codex-quota.js';
import limitQuota from '../src/hud/components/limit-quota.js';
import todoProgress from '../src/hud/components/todo-progress.js';
import sessionCost from '../src/hud/components/session-cost.js';
import releaseInfo from '../src/hud/components/release-info.js';
import worktreeCount from '../src/hud/components/worktree-count.js';
import configCounts from '../src/hud/components/config-counts.js';
import versionBadge from '../src/hud/components/version-badge.js';
import { dim, stripAnsi } from '../src/hud/colors.js';

function makeCtx(overrides: Partial<GatherContext> = {}): GatherContext {
  return {
    stdin: {},
    git: null,
    transcript: null,
    usage: null,
    codexUsage: null,
    configCounts: null,
    curationCounts: null,
    costHistory: null,
    config: { enabled: true, detail: false, forecast: false, components: [] },
    devflowDir: '/test/.devflow',
    sessionStartTime: null,
    terminalWidth: 120,
    ...overrides,
  };
}

function makeGit(overrides: Partial<GitStatus> = {}): GitStatus {
  return {
    branch: 'main',
    dirty: false,
    staged: false,
    ahead: 0,
    behind: 0,
    filesChanged: 0,
    additions: 0,
    deletions: 0,
    lastTag: null,
    commitsSinceTag: 0,
    worktreeCount: 1,
    timedOut: false,
    ...overrides,
  };
}

function makeTranscript(overrides: Partial<TranscriptData> = {}): TranscriptData {
  return {
    todos: { completed: 0, total: 0 },
    skills: [],
    ...overrides,
  };
}

describe('directory component', () => {
  it('returns directory name from cwd', async () => {
    const ctx = makeCtx({ stdin: { cwd: '/home/user/projects/my-app' } });
    const result = await directory(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('my-app');
  });

  it('returns null when no cwd', async () => {
    const ctx = makeCtx();
    const result = await directory(ctx);
    expect(result).toBeNull();
  });
});

describe('gitBranch component', () => {
  it('returns branch name', async () => {
    const ctx = makeCtx({ git: makeGit({ branch: 'feat/my-feature' }) });
    const result = await gitBranch(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('feat/my-feature');
  });

  it('shows dirty indicator for unstaged changes', async () => {
    const ctx = makeCtx({
      git: makeGit({ branch: 'main', dirty: true }),
    });
    const result = await gitBranch(ctx);
    expect(result!.raw).toBe('main*');
  });

  it('shows staged indicator', async () => {
    const ctx = makeCtx({
      git: makeGit({ branch: 'main', staged: true }),
    });
    const result = await gitBranch(ctx);
    expect(result!.raw).toBe('main+');
    // Green for staged
    expect(result!.text).toContain('\x1b[32m');
  });

  it('shows both dirty and staged indicators', async () => {
    const ctx = makeCtx({
      git: makeGit({ branch: 'main', dirty: true, staged: true }),
    });
    const result = await gitBranch(ctx);
    expect(result!.raw).toBe('main*+');
  });

  it('returns null when no git', async () => {
    const ctx = makeCtx();
    const result = await gitBranch(ctx);
    expect(result).toBeNull();
  });
});

describe('values that git did not give (D-HUD-GIT-UNKNOWN)', () => {
  it('marks the branch when the tree state is not known, and never draws it as clean', async () => {
    const git = makeGit({ branch: 'main', dirty: null, staged: null });
    expect((await gitBranch(makeCtx({ git })))!.raw).toBe('main?');
  });

  it('marks the commits after a tag when their count is not known', async () => {
    const git = makeGit({ lastTag: 'v1.7.0', commitsSinceTag: null });
    expect((await releaseInfo(makeCtx({ git })))!.raw).toBe('v1.7.0 +?');
  });

  it('omits the branch, the counters, the diff and the worktrees', async () => {
    const ctx = makeCtx({
      git: makeGit({ branch: null, ahead: null, behind: null, filesChanged: null, additions: null, deletions: null, worktreeCount: null }),
    });
    for (const component of [gitBranch, gitAheadBehind, diffStats, worktreeCount]) expect(await component(ctx)).toBeNull();
  });
});

describe('gitAheadBehind component', () => {
  it('shows ahead arrow', async () => {
    const ctx = makeCtx({ git: makeGit({ ahead: 3 }) });
    const result = await gitAheadBehind(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toContain('3\u2191');
  });

  it('shows behind arrow', async () => {
    const ctx = makeCtx({ git: makeGit({ behind: 2 }) });
    const result = await gitAheadBehind(ctx);
    expect(result!.raw).toContain('2\u2193');
  });

  it('shows both arrows', async () => {
    const ctx = makeCtx({ git: makeGit({ ahead: 1, behind: 4 }) });
    const result = await gitAheadBehind(ctx);
    expect(result!.raw).toContain('1\u2191');
    expect(result!.raw).toContain('4\u2193');
  });

  it('returns null when both zero', async () => {
    const ctx = makeCtx({ git: makeGit() });
    const result = await gitAheadBehind(ctx);
    expect(result).toBeNull();
  });

  it('returns null when no git', async () => {
    const ctx = makeCtx();
    const result = await gitAheadBehind(ctx);
    expect(result).toBeNull();
  });
});

describe('diffStats component', () => {
  it('shows file count and additions/deletions', async () => {
    const ctx = makeCtx({
      git: makeGit({ filesChanged: 5, additions: 100, deletions: 30 }),
    });
    const result = await diffStats(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toContain('5 files');
    expect(result!.raw).toContain('+100');
    expect(result!.raw).toContain('-30');
    // File count separated from line stats by dot
    expect(result!.raw).toContain('5 files \u00B7 +100');
  });

  it('returns null when all zeros', async () => {
    const ctx = makeCtx({ git: makeGit() });
    const result = await diffStats(ctx);
    expect(result).toBeNull();
  });

  it('returns null when no git', async () => {
    const ctx = makeCtx();
    const result = await diffStats(ctx);
    expect(result).toBeNull();
  });
});

describe('model component', () => {
  it('strips Claude prefix and shows name', async () => {
    const ctx = makeCtx({
      stdin: { model: { display_name: 'Claude Sonnet 4' } },
    });
    const result = await model(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('Sonnet 4');
  });

  it('shows context window size in parens', async () => {
    const ctx = makeCtx({
      stdin: {
        model: { display_name: 'Opus 4.6' },
        context_window: { context_window_size: 1000000 },
      },
    });
    const result = await model(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('Opus 4.6 [1M]');
  });

  it('shows sub-million context as k', async () => {
    const ctx = makeCtx({
      stdin: {
        model: { display_name: 'Claude Haiku 4.5' },
        context_window: { context_window_size: 200000 },
      },
    });
    const result = await model(ctx);
    expect(result!.raw).toBe('Haiku 4.5 [200k]');
  });

  it('strips existing context info from display_name', async () => {
    const ctx = makeCtx({
      stdin: {
        model: { display_name: 'Opus 4.6 (1M context)' },
        context_window: { context_window_size: 1000000 },
      },
    });
    const result = await model(ctx);
    expect(result!.raw).toBe('Opus 4.6 [1M]');
  });

  it('handles names without Claude prefix', async () => {
    const ctx = makeCtx({
      stdin: { model: { display_name: 'Opus 4.6' } },
    });
    const result = await model(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('Opus 4.6');
  });

  it.each([Number.POSITIVE_INFINITY, Number.NaN, -1])(
    'omits a window size of %s',
    async (size) => {
      const result = await model(makeCtx({
        stdin: { model: { display_name: 'Opus 4.6' }, context_window: { context_window_size: size } },
      }));
      expect(result!.raw).toBe('Opus 4.6');
    },
  );

  it('returns null when no model', async () => {
    const ctx = makeCtx();
    const result = await model(ctx);
    expect(result).toBeNull();
  });
});

describe('formatTokenCount', () => {
  it.each([
    [0, '0'],
    [850, '850'],
    [1_000, '1k'],
    [40_000, '40k'],
    [210_400, '210k'],
    [999_499, '999k'],
    [999_500, '1M'],
    [1_000_000, '1M'],
    [1_500_000, '1.5M'],
  ])('formats %i as %s', (tokens, expected) => {
    expect(formatTokenCount(tokens)).toBe(expected);
  });
});

describe('contextUsage component', () => {
  function ctxWith(contextWindow: StdinData['context_window']): GatherContext {
    return makeCtx({ stdin: { context_window: contextWindow } });
  }

  it('shows tokens against the window, counting cache tokens', async () => {
    const result = await contextUsage(ctxWith({
      context_window_size: 1_000_000,
      current_usage: {
        input_tokens: 2_000,
        cache_read_input_tokens: 200_000,
        cache_creation_input_tokens: 8_000,
        output_tokens: 5_000,
      },
      used_percentage: 77,
    }));
    expect(result!.raw).toBe('Context ██░░░░░░ 210k / 1M');
    expect(result!.raw).not.toContain('%');
    // 21% of the window: green
    expect(result!.text).toContain('\x1b[32m');
  });

  it('shows green below 50% of the window', async () => {
    const result = await contextUsage(ctxWith({
      context_window_size: 200_000,
      current_usage: { input_tokens: 50_000 },
    }));
    expect(result!.raw).toBe('Context ██░░░░░░ 50k / 200k');
    expect(result!.text).toContain('\x1b[32m');
  });

  it('shows yellow from 50% to 79% of the window', async () => {
    const result = await contextUsage(ctxWith({
      context_window_size: 200_000,
      current_usage: { input_tokens: 10_000, cache_read_input_tokens: 100_000 },
    }));
    expect(result!.raw).toContain('110k / 200k');
    expect(result!.text).toContain('\x1b[33m');
  });

  it('shows red from 80% of the window', async () => {
    const result = await contextUsage(ctxWith({
      context_window_size: 200_000,
      current_usage: { input_tokens: 180_000 },
    }));
    expect(result!.raw).toBe('Context ███████░ 180k / 200k');
    expect(result!.text).toContain('\x1b[31m');
  });

  it('keeps the bar at its width when tokens exceed the window', async () => {
    const result = await contextUsage(ctxWith({
      context_window_size: 200_000,
      current_usage: { input_tokens: 250_000 },
    }));
    expect(result!.raw).toBe('Context ████████ 250k / 200k');
  });

  it('falls back to used_percentage without current_usage', async () => {
    const result = await contextUsage(ctxWith({ context_window_size: 200_000, used_percentage: 42 }));
    expect(result!.raw).toBe('Context ███░░░░░ 42%');
  });

  it('falls back to used_percentage without the window size', async () => {
    const result = await contextUsage(ctxWith({
      current_usage: { input_tokens: 50_000 },
      used_percentage: 42,
    }));
    expect(result!.raw).toContain(' 42%');
  });

  it('falls back to used_percentage when the window size is 0', async () => {
    const result = await contextUsage(ctxWith({
      context_window_size: 0,
      current_usage: { input_tokens: 50_000 },
      used_percentage: 42,
    }));
    expect(result!.raw).toContain(' 42%');
  });

  it('renders 0% as a valid green bar', async () => {
    const result = await contextUsage(ctxWith({ context_window_size: 200_000, used_percentage: 0 }));
    expect(result!.raw).toBe('Context ░░░░░░░░ 0%');
  });

  it('ignores malformed cache counts', async () => {
    const result = await contextUsage(ctxWith({
      context_window_size: 200_000,
      current_usage: {
        input_tokens: 40_000,
        cache_read_input_tokens: Number.NaN,
        cache_creation_input_tokens: -5,
      },
    }));
    expect(result!.raw).toContain('40k / 200k');
  });

  it('shows 0 tokens before the first API call (current_usage null)', async () => {
    const result = await contextUsage(ctxWith({
      context_window_size: 1_000_000,
      current_usage: null,
      used_percentage: null,
    }));
    expect(result!.raw).toBe('Context ░░░░░░░░ 0 / 1M');
  });

  it('keeps the fallback bar at its width above 100%', async () => {
    const result = await contextUsage(ctxWith({ used_percentage: 120 }));
    expect(result!.raw).toBe('Context ████████ 120%');
  });

  it('returns null when no usable data exists', async () => {
    expect(await contextUsage(makeCtx())).toBeNull();
    expect(await contextUsage(ctxWith({ context_window_size: 200_000 }))).toBeNull();
  });
});

describe('sessionDuration component', () => {
  it('shows minutes', async () => {
    const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
    const ctx = makeCtx({ sessionStartTime: tenMinutesAgo });
    const result = await sessionDuration(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toContain('10m');
  });

  it('shows hours and minutes', async () => {
    const ninetyMinutesAgo = Date.now() - 90 * 60 * 1000;
    const ctx = makeCtx({ sessionStartTime: ninetyMinutesAgo });
    const result = await sessionDuration(ctx);
    expect(result!.raw).toContain('1h 30m');
  });

  it('returns null when no start time', async () => {
    const ctx = makeCtx();
    const result = await sessionDuration(ctx);
    expect(result).toBeNull();
  });
});

describe('usageQuota component', () => {
  it('shows both windows when available (no Session prefix)', async () => {
    const ctx = makeCtx({
      usage: { fiveHourPercent: 45, sevenDayPercent: 70, fiveHourResetsAt: null, sevenDayResetsAt: null },
    });
    const result = await usageQuota(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).not.toContain('Session');
    expect(result!.raw).toContain('5h');
    expect(result!.raw).toContain('45%');
    expect(result!.raw).toContain('7d');
    expect(result!.raw).toContain('70%');
    expect(result!.raw).toContain('\u2588'); // filled bar
  });

  it('shows only 5h window when 7d is null', async () => {
    const ctx = makeCtx({
      usage: { fiveHourPercent: 30, sevenDayPercent: null, fiveHourResetsAt: null, sevenDayResetsAt: null },
    });
    const result = await usageQuota(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).not.toContain('Session');
    expect(result!.raw).toContain('5h');
    expect(result!.raw).toContain('30%');
    expect(result!.raw).not.toContain('7d');
  });

  it('shows only 7d window when 5h is null', async () => {
    const ctx = makeCtx({
      usage: { fiveHourPercent: null, sevenDayPercent: 70, fiveHourResetsAt: null, sevenDayResetsAt: null },
    });
    const result = await usageQuota(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).not.toContain('Session');
    expect(result!.raw).toContain('7d');
    expect(result!.raw).toContain('70%');
    expect(result!.raw).not.toContain('5h');
  });

  it('returns null when no usage data', async () => {
    const ctx = makeCtx();
    const result = await usageQuota(ctx);
    expect(result).toBeNull();
  });

  it('returns null when both percentages are null', async () => {
    const ctx = makeCtx({
      usage: { fiveHourPercent: null, sevenDayPercent: null, fiveHourResetsAt: null, sevenDayResetsAt: null },
    });
    const result = await usageQuota(ctx);
    expect(result).toBeNull();
  });

  it('shows countdown with hours+minutes for 5h window', async () => {
    // Add 30 extra seconds as buffer to avoid off-by-one-minute edge cases
    const twoHours15MinFromNow = Math.floor(Date.now() / 1000) + 2 * 3600 + 15 * 60 + 30;
    const ctx = makeCtx({
      usage: { fiveHourPercent: 45, sevenDayPercent: null, fiveHourResetsAt: twoHours15MinFromNow, sevenDayResetsAt: null },
    });
    const result = await usageQuota(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toContain('(2h 15m)');
  });

  it('shows countdown with days+hours for 7d window', async () => {
    // Add 30 extra seconds as buffer
    const threeDays12HoursFromNow = Math.floor(Date.now() / 1000) + 3 * 86400 + 12 * 3600 + 30;
    const ctx = makeCtx({
      usage: { fiveHourPercent: null, sevenDayPercent: 70, fiveHourResetsAt: null, sevenDayResetsAt: threeDays12HoursFromNow },
    });
    const result = await usageQuota(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toContain('(3d 12h)');
  });

  it('shows countdown with minutes only', async () => {
    // Add 30 extra seconds as buffer
    const fortyFiveMinFromNow = Math.floor(Date.now() / 1000) + 45 * 60 + 30;
    const ctx = makeCtx({
      usage: { fiveHourPercent: 20, sevenDayPercent: null, fiveHourResetsAt: fortyFiveMinFromNow, sevenDayResetsAt: null },
    });
    const result = await usageQuota(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toContain('(45m)');
  });

  it('countdown is placed after percent in parentheses', async () => {
    const twoHoursFromNow = Math.floor(Date.now() / 1000) + 2 * 3600;
    const ctx = makeCtx({
      usage: { fiveHourPercent: 45, sevenDayPercent: null, fiveHourResetsAt: twoHoursFromNow, sevenDayResetsAt: null },
    });
    const result = await usageQuota(ctx);
    expect(result).not.toBeNull();
    const raw = result!.raw;
    const percentIdx = raw.indexOf('45%');
    const parenIdx = raw.indexOf('(');
    expect(percentIdx).toBeLessThan(parenIdx);
  });

  it('expired resets_at shows no countdown', async () => {
    const oneHourAgo = Math.floor(Date.now() / 1000) - 3600;
    const ctx = makeCtx({
      usage: { fiveHourPercent: 45, sevenDayPercent: null, fiveHourResetsAt: oneHourAgo, sevenDayResetsAt: null },
    });
    const result = await usageQuota(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).not.toContain('(');
  });

  it('null resets_at shows no countdown', async () => {
    const ctx = makeCtx({
      usage: { fiveHourPercent: 45, sevenDayPercent: 70, fiveHourResetsAt: null, sevenDayResetsAt: null },
    });
    const result = await usageQuota(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).not.toContain('(');
  });
});

describe('weekForecast component', () => {
  const nowMs = Date.parse('2026-11-23T12:00:00Z');
  const hourMs = 3_600_000;
  const resetIn = (hours: number) => (nowMs + hours * hourMs) / 1000;
  const week = (usedPercentage: unknown, resetsAt: unknown = resetIn(84)) => ({
    rate_limits: { seven_day: { used_percentage: usedPercentage, resets_at: resetsAt } },
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);
  });
  afterEach(() => vi.useRealTimers());

  function renderForecast(stdin: unknown) {
    return weekForecast(makeCtx({ stdin: stdin as StdinData }));
  }

  it.each([
    [40, 84, '→ 80% by reset'],
    [80, 82, '→ 156% by reset, runs out in 21h 30m'],
    [70, 84, '→ 140% by reset, runs out in 1d 12h'],
    [50, 84, '→ 100% by reset, runs out in 3d 12h'],
    // The estimate reaches 100% less than half a millisecond after reset.
    [49.99999998, 84, '→ 100% by reset'],
    [99, 162, '→ >999% by reset, runs out in 3m'],
    [100, 84, '→ 200% by reset'],
    [0, 84, '→ 0% by reset'],
    [99.99, 84, '→ 200% by reset, runs out in 0m'],
  ] as const)('shows dim text for %s%% used and %s hours left', async (percent, hours, expected) => {
    expect(await renderForecast(week(percent, resetIn(hours)))).toEqual({
      text: dim(expected),
      raw: expected,
    });
  });

  it.each([
    ['no rate_limits', {}],
    ['no seven_day', { rate_limits: {} }],
    ['a null seven_day', { rate_limits: { seven_day: null } }],
    ['a string seven_day', { rate_limits: { seven_day: '40' } }],
    ['an array seven_day', { rate_limits: { seven_day: [] } }],
    ['a string percent', week('40')],
    ['NaN percent', week(NaN)],
    ['infinite percent', week(Infinity)],
    ['negative percent', week(-1)],
    ['percent above 100', week(101)],
    ['no reset', { rate_limits: { seven_day: { used_percentage: 40 } } }],
    ['a string reset', week(40, String(resetIn(84)))],
    ['an infinite reset', week(40, Infinity)],
    ['a reset at now', week(40, resetIn(0))],
    ['a past reset', week(40, resetIn(-1))],
    ['a reset more than 8 days away', week(40, resetIn(8 * 24) + 1)],
    ['a reset in milliseconds', week(40, resetIn(84) * 1000)],
    ['only 5 hours elapsed', week(40, resetIn(163))],
  ] as const)('shows nothing with %s', async (_label, stdin) => {
    expect(await renderForecast(stdin)).toBeNull();
  });

  it.each([
    [999.49, '999%'],
    [999.5, '>999%'],
  ] as const)('formats a forecast of %s as %s', (percent, text) => {
    expect(forecastPercentText(percent)).toBe(text);
  });

  it('returns no forecast for a past reset without the parser', () => {
    expect(weekForecastFrom({ usedPercent: 40, resetsAtMs: nowMs - 1000 }, nowMs)).toBeNull();
  });

  it('accepts a reset exactly 8 days away but not one second later', () => {
    const reset = resetIn(8 * 24);
    const accepted = parseWeekPoint(week(40, reset).rate_limits.seven_day, nowMs);
    const refused = parseWeekPoint(week(40, reset + 1).rate_limits.seven_day, nowMs);
    expect([accepted, refused]).toEqual([{ usedPercent: 40, resetsAtMs: reset * 1000 }, null]);
  });

  it('starts the forecast at exactly 5 hours and 144 seconds elapsed', async () => {
    const reset = resetIn(163) - 144;
    vi.setSystemTime(nowMs - 1);
    const before = await renderForecast(week(1, reset));
    vi.setSystemTime(nowMs);
    const at = await renderForecast(week(1, reset));
    expect([before, at]).toEqual([null, { text: dim('→ 33% by reset'), raw: '→ 33% by reset' }]);
  });
});

describe('codexQuota component', () => {
  const nowSec = (): number => Math.floor(Date.now() / 1000);
  // 30 extra seconds keep each countdown off a minute boundary.
  const sixDays21HoursFromNow = (): number => nowSec() + 6 * 86400 + 21 * 3600 + 30;

  it('shows the weekly window alone on a plan with no 5h window', async () => {
    const ctx = makeCtx({
      codexUsage: {
        windows: [{ minutes: 10080, usedPercent: 2, resetsAt: sixDays21HoursFromNow() }],
        limitReached: null,
        observedAt: Date.now(),
      },
    });
    const result = await codexQuota(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe(`Codex 7d ${'\u2591'.repeat(8)} 2% (6d 21h)`);
  });

  it('shows 5h and 7d in usage-quota style, joined by a middle dot', async () => {
    const ctx = makeCtx({
      codexUsage: {
        windows: [
          { minutes: 300, usedPercent: 40, resetsAt: nowSec() + 3600 + 2 * 60 + 30 },
          { minutes: 10080, usedPercent: 12, resetsAt: nowSec() + 3 * 86400 + 4 * 3600 + 30 },
        ],
        limitReached: null,
        observedAt: Date.now(),
      },
    });
    const result = await codexQuota(ctx);
    expect(result).not.toBeNull();
    expect(stripAnsi(result!.text)).toBe(result!.raw);
    expect(result!.raw).toMatch(/^Codex 5h .{8} 40% \(1h 2m\) \u00B7 7d .{8} 12% \(3d 4h\)$/);
  });

  it('renders a window whose reset time has passed as "reset", with no percent, bar or countdown', async () => {
    const ctx = makeCtx({
      codexUsage: {
        windows: [{ minutes: 10080, usedPercent: 88, resetsAt: nowSec() - 60 }],
        limitReached: null,
        observedAt: Date.now(),
      },
    });
    const result = await codexQuota(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('Codex 7d reset');
    expect(stripAnsi(result!.text)).toBe(result!.raw);
  });

  it.each([
    [599_000, ''],
    [599_999, ''],
    [600_000, ' · data 10m old'],
    [3_599_999, ' · data 59m old'],
  ])('formats a Codex reading %i ms old with suffix %j', async (ageMs, suffix) => {
    const now = 1_800_000_000_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const result = await codexQuota(makeCtx({
        codexUsage: {
          windows: [{ minutes: 10080, usedPercent: 64, resetsAt: now / 1000 - 60 }],
          limitReached: null,
          observedAt: now - ageMs,
        },
      }));
      expect(result?.raw).toBe(`Codex 7d reset${suffix}`);
      expect(stripAnsi(result!.text)).toBe(result?.raw);
      expect(result?.text.endsWith(`\x1b[2m7d reset\x1b[0m${suffix ? `\x1b[2m${suffix}\x1b[0m` : ''}`)).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  it('ends with the data age in hours, then days, once the record is an hour old', async () => {
    const at = (observedAt: number) =>
      makeCtx({
        codexUsage: {
          windows: [{ minutes: 10080, usedPercent: 64, resetsAt: nowSec() - 60 }],
          limitReached: null,
          observedAt: observedAt * 1000,
        },
      });
    const hours = await codexQuota(at(nowSec() - 3 * 3600 - 30));
    expect(hours!.raw).toBe('Codex 7d reset · data 3h old');
    expect(stripAnsi(hours!.text)).toBe(hours!.raw);
    expect((await codexQuota(at(nowSec() - 2 * 86400 - 30)))!.raw).toBe('Codex 7d reset · data 2d old');
  });

  it('switches to the age at exactly one hour, and to days at exactly 24 hours', async () => {
    const at = (observedAt: number) =>
      makeCtx({
        codexUsage: {
          windows: [{ minutes: 10080, usedPercent: 64, resetsAt: nowSec() - 60 }],
          limitReached: null,
          observedAt: observedAt * 1000,
        },
      });
    expect((await codexQuota(at(nowSec() - 3600)))!.raw).toBe('Codex 7d reset · data 1h old');
    expect((await codexQuota(at(nowSec() - 86400 + 60)))!.raw).toBe('Codex 7d reset · data 23h old');
    expect((await codexQuota(at(nowSec() - 86400)))!.raw).toBe('Codex 7d reset · data 1d old');
  });

  it('shows no age for a record observed in the future', async () => {
    const ctx = makeCtx({
      codexUsage: {
        windows: [{ minutes: 10080, usedPercent: 12, resetsAt: nowSec() + 86400 + 30 }],
        limitReached: null,
        observedAt: (nowSec() + 7200) * 1000,
      },
    });
    const result = await codexQuota(ctx);
    expect(result!.raw).not.toContain('old');
    expect(result!.text).not.toContain('\x1b[2m\x1b[0m');
  });

  it('resets only the window that has passed its reset time', async () => {
    const ctx = makeCtx({
      codexUsage: {
        windows: [
          { minutes: 300, usedPercent: 90, resetsAt: nowSec() - 5 },
          { minutes: 10080, usedPercent: 12, resetsAt: nowSec() + 86400 + 30 },
        ],
        limitReached: null,
        observedAt: Date.now(),
      },
    });
    const raw = (await codexQuota(ctx))!.raw;
    expect(raw).toContain('Codex 5h reset \u00B7 7d ');
    expect(raw).toContain('12% (1d)');
  });

  it('appends a red limited marker when a limit is reached', async () => {
    const ctx = makeCtx({
      codexUsage: {
        windows: [{ minutes: 10080, usedPercent: 100, resetsAt: nowSec() + 86400 }],
        limitReached: 'reached',
        observedAt: Date.now(),
      },
    });
    const result = await codexQuota(ctx);
    expect(result!.raw.endsWith(' limited')).toBe(true);
    expect(result!.text).toContain('\x1b[31mlimited');
  });

  it('shows no limited marker once every window has reset', async () => {
    const ctx = makeCtx({
      codexUsage: {
        windows: [{ minutes: 10080, usedPercent: 100, resetsAt: nowSec() - 60 }],
        limitReached: 'reached',
        observedAt: Date.now(),
      },
    });
    const result = await codexQuota(ctx);
    expect(result!.raw).not.toContain('limited');
  });

  it('returns null when there is no Codex data', async () => {
    expect(await codexQuota(makeCtx())).toBeNull();
  });

  it('returns null when the data holds no window', async () => {
    const ctx = makeCtx({ codexUsage: { windows: [], limitReached: null, observedAt: Date.now() } });
    expect(await codexQuota(ctx)).toBeNull();
  });
});

describe('limitQuota component', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const resetsAt = now / 1000 + 3600;
  const gemini = {
    id: 'gemini', observedAt: now,
    windows: [{ kind: 'five_hour', pool: 'gemini', usedPercent: 25, resetsAt, limited: false }],
  } as const;
  const kimi = {
    id: 'kimi', observedAt: now,
    windows: [{ kind: 'month', pool: 'main', usedPercent: 50, resetsAt, limited: false }],
  } as const;
  const cursor = {
    id: 'cursor', observedAt: now,
    windows: [
      { kind: 'month', pool: 'spend', usedPercent: 50, resetsAt: resetsAt + 86400, limited: false },
      { kind: 'week', pool: 'included', usedPercent: 25, resetsAt, limited: false },
    ],
  } as const;

  beforeEach(() => vi.spyOn(Date, 'now').mockReturnValue(now));
  afterEach(() => vi.restoreAllMocks());

  it.each([[gemini, kimi], [kimi, gemini]])('shows Gemini before Kimi in either input order', async (first, second) => {
    const result = await limitQuota(makeCtx({ providerLimits: [first, second] }));
    expect(result?.raw).toBe('Gemini 5h ██░░░░░░ 25% (1h)\nKimi 1mo ████░░░░ 50% (1h)');
  });

  it('shows the Cursor week and month on a line after Kimi', async () => {
    const result = await limitQuota(makeCtx({ terminalWidth: 100, providerLimits: [cursor, kimi, gemini] }));
    expect(result?.raw.split('\n')).toEqual([
      'Gemini 5h ██░░░░░░ 25% (1h)',
      'Kimi 1mo ████░░░░ 50% (1h)',
      'Cursor 7d ██░░░░░░ 25% (1h) · 1mo ████░░░░ 50% (1d 1h)',
    ]);
  });

  it('skips unsupported Cursor windows and leaves the supported window unchanged', async () => {
    const week = cursor.windows[1];
    const clean = makeCtx({ providerLimits: [{ ...cursor, windows: [week] }] });
    const mixed = makeCtx({ providerLimits: [{ ...cursor, windows: [
      week,
      { ...week, kind: 'five_hour', usedPercent: 100, limited: true },
      { ...cursor.windows[0], pool: 'main', usedPercent: 100, limited: true },
    ] }] });
    const baseline = await limitQuota(clean);

    expect(baseline?.raw).toBe('Cursor 7d ██░░░░░░ 25% (1h)');
    expect(await limitQuota(mixed)).toEqual(baseline);
  });

  it('chooses the Cursor included pool when the month percents tie', async () => {
    const spend = cursor.windows[0];
    const included = { ...spend, pool: 'included', resetsAt } as const;
    const result = await limitQuota(makeCtx({ providerLimits: [{ ...cursor, windows: [spend, included] }] }));
    expect(result?.raw).toBe('Cursor 1mo ████░░░░ 50% (1h)');
  });

  it('drops the Cursor limited marker when only the full included pool is live', async () => {
    const spend = { ...cursor.windows[0], resetsAt: now / 1000 + 10, limited: true };
    const included = { ...cursor.windows[0], pool: 'included', usedPercent: 100, limited: true } as const;
    const ctx = makeCtx({ providerLimits: [{ ...cursor, windows: [spend, included] }] });

    expect((await limitQuota(ctx))?.raw).toBe('Cursor 1mo ████████ 100% (1d 1h) limited');
    vi.spyOn(Date, 'now').mockReturnValue(now + 10_000);
    expect((await limitQuota(ctx))?.raw).toBe('Cursor 1mo ████████ 100% (1d)');
  });

  it('skips a percent outside the bar range without hiding the live window', async () => {
    const windows = [
      ...kimi.windows,
      { kind: 'week', pool: 'main', usedPercent: Infinity, resetsAt, limited: true },
    ] as const;
    const result = await limitQuota(makeCtx({ providerLimits: [{ ...kimi, windows }] }));
    expect(result?.raw).toBe('Kimi 1mo ████░░░░ 50% (1h)');
  });

  it('hides a stale row at 600 seconds without hiding a row one millisecond younger', async () => {
    const result = await limitQuota(makeCtx({
      providerLimits: [{ ...gemini, observedAt: now - 600_000 }, { ...kimi, observedAt: now - 599_999 }],
    }));
    expect(result?.raw).toBe('Kimi 1mo ████░░░░ 50% (1h)');
  });

  it.each([
    { reason: 'no rows', rows: [] },
    { reason: 'no windows', rows: [{ ...gemini, windows: [] }] },
    { reason: 'all windows reset', rows: [{ ...gemini, windows: [{ ...gemini.windows[0], resetsAt: now / 1000 }] }] },
  ])('returns null with $reason', async ({ rows }) => {
    expect(await limitQuota(makeCtx({ providerLimits: rows }))).toBeNull();
  });

  it('returns null with nine windows in one row', async () => {
    const kinds = ['five_hour', 'week', 'month'] as const;
    const pools = ['main', 'code', 'other'] as const;
    const windows = kinds.flatMap(kind => pools.map(pool => ({ ...kimi.windows[0], kind, pool })));

    expect(await limitQuota(makeCtx({ providerLimits: [{ ...kimi, windows }] }))).toBeNull();
  });

  it('returns null with nine provider rows', async () => {
    const providerLimits = Array.from({ length: 9 }, (_, index) => ({ ...gemini, observedAt: now - index }));

    expect(await limitQuota(makeCtx({ providerLimits }))).toBeNull();
  });

  it.each([
    [35, true, ' \x1b[31mlimited\x1b[0m'],
    [100, false, ' \x1b[31mlimited\x1b[0m'],
    [99, false, ''],
  ] as const)('shows the correct marker for %i percent and limited flag %s', async (usedPercent, limited, suffix) => {
    const windows = [{ ...gemini.windows[0], usedPercent, limited }];
    const result = await limitQuota(makeCtx({ providerLimits: [{ ...gemini, windows }] }));
    expect(result?.text.split('\x1b[2m (1h)\x1b[0m')).toEqual([expect.any(String), suffix]);
  });

  it('shows a reset kind in dim text without a limited marker', async () => {
    const windows = [
      ...kimi.windows,
      { kind: 'week', pool: 'code', usedPercent: 100, resetsAt: now / 1000, limited: true },
    ] as const;
    const result = await limitQuota(makeCtx({ providerLimits: [{ ...kimi, windows }] }));
    expect(result?.raw).toBe('Kimi 7d reset · 1mo ████░░░░ 50% (1h)');
    expect(result?.text).toContain('\x1b[2m7d reset\x1b[0m');
  });

  it('keeps a live limited marker from a pool with a lower percent', async () => {
    const windows = [
      ...kimi.windows,
      { ...kimi.windows[0], pool: 'code', usedPercent: 25, limited: true },
    ] as const;
    const result = await limitQuota(makeCtx({ providerLimits: [{ ...kimi, windows }] }));
    expect(result?.raw).toBe('Kimi 1mo ████░░░░ 50% (1h) limited');
  });

  it('chooses the next live pool when the highest pool resets', async () => {
    const windows = [
      ...kimi.windows,
      { ...kimi.windows[0], pool: 'code', usedPercent: 100, resetsAt: now / 1000 + 10, limited: true },
    ] as const;
    const ctx = makeCtx({ providerLimits: [{ ...kimi, windows }] });

    expect((await limitQuota(ctx))?.raw).toBe('Kimi 1mo ████████ 100% (0m) limited');
    vi.spyOn(Date, 'now').mockReturnValue(now + 10_000);
    expect((await limitQuota(ctx))?.raw).toBe('Kimi 1mo ████░░░░ 50% (59m)');
  });

  it.each([
    [50, '1h'],
    [40, '2h'],
  ])('breaks a %i percent pool tie by primary pool and then by pool order', async (mainPercent, countdown) => {
    const windows = [
      { ...kimi.windows[0], pool: 'other', resetsAt: resetsAt + 7200 },
      { ...kimi.windows[0], pool: 'code', resetsAt: resetsAt + 3600 },
      { ...kimi.windows[0], usedPercent: mainPercent },
    ] as const;
    const result = await limitQuota(makeCtx({ providerLimits: [{ ...kimi, windows }] }));
    expect(result?.raw).toBe(`Kimi 1mo ████░░░░ 50% (${countdown})`);
  });

  it.each([
    [75, '7d ██████░░ 75%'],
    [50, '1mo ████░░░░ 50%'],
  ])('shows only the highest live window below 100 columns when the week is at %i%%', async (usedPercent, part) => {
    const windows = [
      ...kimi.windows,
      { kind: 'week', pool: 'main', usedPercent, resetsAt, limited: false },
      { kind: 'five_hour', pool: 'main', usedPercent: 100, resetsAt: now / 1000, limited: true },
    ] as const;
    const result = await limitQuota(makeCtx({ terminalWidth: 99, providerLimits: [gemini, { ...kimi, windows }] }));
    expect(result?.raw).toBe(`Gemini 5h ██░░░░░░ 25%\nKimi ${part}`);
  });
});

describe('formatCountdown', () => {
  it('returns empty string for a past timestamp', () => {
    const oneHourAgo = Math.floor(Date.now() / 1000) - 3600;
    expect(formatCountdown(oneHourAgo)).toBe('');
  });

  it('returns hours and minutes for a 2h 30m remaining timestamp', () => {
    const twoHours30Min = Math.floor(Date.now() / 1000) + 2 * 3600 + 30 * 60 + 30;
    expect(formatCountdown(twoHours30Min)).toBe('2h 30m');
  });

  it('returns days and hours for a 2d 5h remaining timestamp', () => {
    const twoDays5Hours = Math.floor(Date.now() / 1000) + 2 * 86400 + 5 * 3600 + 30;
    expect(formatCountdown(twoDays5Hours)).toBe('2d 5h');
  });

  it('returns minutes only when under 1 hour remaining', () => {
    const fortyFiveMin = Math.floor(Date.now() / 1000) + 45 * 60 + 30;
    expect(formatCountdown(fortyFiveMin)).toBe('45m');
  });

  it('omits zero-minute sub-unit for exact day counts', () => {
    // Exactly 3 days: no leftover hours
    const exactlyThreeDays = Math.floor(Date.now() / 1000) + 3 * 86400 + 30;
    expect(formatCountdown(exactlyThreeDays)).toBe('3d');
  });

  it('omits zero-minute sub-unit for exact hour counts', () => {
    // Exactly 2 hours: no leftover minutes
    const exactlyTwoHours = Math.floor(Date.now() / 1000) + 2 * 3600 + 30;
    expect(formatCountdown(exactlyTwoHours)).toBe('2h');
  });
});

describe('todoProgress component', () => {
  it('shows progress in dim', async () => {
    const transcript = makeTranscript({
      todos: { completed: 3, total: 5 },
    });
    const ctx = makeCtx({ transcript });
    const result = await todoProgress(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('3/5 todos');
    // Dim styling
    expect(result!.text).toContain('\x1b[2m');
  });

  it('returns null when no todos', async () => {
    const transcript = makeTranscript();
    const ctx = makeCtx({ transcript });
    const result = await todoProgress(ctx);
    expect(result).toBeNull();
  });
});

describe('sessionCost component', () => {
  it('shows cost formatted as dollars', async () => {
    const ctx = makeCtx({
      stdin: { cost: { total_cost_usd: 0.42 } },
    });
    const result = await sessionCost(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('$0.42');
    // Dim styling
    expect(result!.text).toContain('\x1b[2m');
  });

  it('formats to two decimal places', async () => {
    const ctx = makeCtx({
      stdin: { cost: { total_cost_usd: 1.5 } },
    });
    const result = await sessionCost(ctx);
    expect(result!.raw).toBe('$1.50');
  });

  it('returns null when no cost data', async () => {
    const ctx = makeCtx();
    const result = await sessionCost(ctx);
    expect(result).toBeNull();
  });

  it('returns null when cost field exists but total_cost_usd is missing', async () => {
    const ctx = makeCtx({
      stdin: { cost: {} },
    });
    const result = await sessionCost(ctx);
    expect(result).toBeNull();
  });

  it('shows weekly and monthly cost when costHistory is present', async () => {
    const ctx = makeCtx({
      stdin: { cost: { total_cost_usd: 1.42 } },
      costHistory: { weeklyCost: 18.50, monthlyCost: 62.30 },
    });
    const result = await sessionCost(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toContain('$1.42');
    expect(result!.raw).toContain('$18.50/wk');
    expect(result!.raw).toContain('$62.30/mo');
  });

  it('shows session cost only when costHistory is null', async () => {
    const ctx = makeCtx({
      stdin: { cost: { total_cost_usd: 1.42 } },
      costHistory: null,
    });
    const result = await sessionCost(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('$1.42');
    expect(result!.raw).not.toContain('/wk');
    expect(result!.raw).not.toContain('/mo');
  });

  it('shows weekly but not monthly when only weeklyCost is present', async () => {
    const ctx = makeCtx({
      stdin: { cost: { total_cost_usd: 1.42 } },
      costHistory: { weeklyCost: 18.50, monthlyCost: null },
    });
    const result = await sessionCost(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toContain('$18.50/wk');
    expect(result!.raw).not.toContain('/mo');
  });
});

describe('releaseInfo component', () => {
  it('shows tag and commits since', async () => {
    const ctx = makeCtx({
      git: makeGit({ lastTag: 'v1.7.0', commitsSinceTag: 5 }),
    });
    const result = await releaseInfo(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('v1.7.0 +5');
  });

  it('shows tag only when count is 0', async () => {
    const ctx = makeCtx({
      git: makeGit({ lastTag: 'v1.7.0', commitsSinceTag: 0 }),
    });
    const result = await releaseInfo(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('v1.7.0');
  });

  it('returns null when no tags', async () => {
    const ctx = makeCtx({ git: makeGit() });
    const result = await releaseInfo(ctx);
    expect(result).toBeNull();
  });

  it('returns null when no git', async () => {
    const ctx = makeCtx();
    const result = await releaseInfo(ctx);
    expect(result).toBeNull();
  });
});

describe('worktreeCount component', () => {
  it('shows count when greater than 1', async () => {
    const ctx = makeCtx({
      git: makeGit({ worktreeCount: 3 }),
    });
    const result = await worktreeCount(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('3 worktrees');
  });

  it('returns null when only 1 worktree', async () => {
    const ctx = makeCtx({ git: makeGit() });
    const result = await worktreeCount(ctx);
    expect(result).toBeNull();
  });

  it('returns null when no git', async () => {
    const ctx = makeCtx();
    const result = await worktreeCount(ctx);
    expect(result).toBeNull();
  });
});

describe('configCounts component', () => {
  it('includes skills count from transcript', async () => {
    const transcript = makeTranscript({
      skills: ['software-design', 'testing', 'patterns'],
    });
    const ctx = makeCtx({
      transcript,
      configCounts: { claudeMdFiles: 1, rules: 0, mcpServers: 2, hooks: 3 },
    });
    const result = await configCounts(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toContain('3 skills');
    expect(result!.raw).toContain('1 CLAUDE.md');
    expect(result!.raw).toContain('2 MCPs');
    expect(result!.raw).toContain('3 hooks');
  });

  it('omits skills when transcript has none', async () => {
    const ctx = makeCtx({
      configCounts: { claudeMdFiles: 1, rules: 0, mcpServers: 0, hooks: 0 },
    });
    const result = await configCounts(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).not.toContain('skills');
  });

  it('displays rules count when non-zero', async () => {
    const ctx = makeCtx({
      configCounts: { claudeMdFiles: 0, rules: 2, mcpServers: 0, hooks: 0 },
    });
    const result = await configCounts(ctx);
    expect(result).not.toBeNull();
    expect(result!.raw).toContain('2 rules');
  });
});

describe('stripAnsi', () => {
  it('removes ANSI escape codes', () => {
    const colored = '\x1b[31mred\x1b[0m text';
    expect(stripAnsi(colored)).toBe('red text');
  });

  it('handles strings without ANSI codes', () => {
    expect(stripAnsi('plain text')).toBe('plain text');
  });
});

describe('versionBadge component', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  // The seeded cache entries keep the component off the npm registry.
  async function installedWithLatest(installed: string, latest: string): Promise<string> {
    const devflowDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-badge-'));
    dirs.push(devflowDir);
    fs.writeFileSync(path.join(devflowDir, 'manifest.json'), JSON.stringify({ version: installed }));
    await writeCache(hudCacheDir(devflowDir), 'version-check', { latest }, 60_000);
    await writeCache(hudCacheDir(devflowDir), 'version-checked', true, 60_000);
    return devflowDir;
  }

  it('tells the user to update with @latest when a newer release exists', async () => {
    const devflowDir = await installedWithLatest('3.12.0', '3.12.1');
    const result = await versionBadge(makeCtx({ devflowDir }));
    expect(result).not.toBeNull();
    expect(result!.raw).toBe('✦ Devflow v3.12.1 · update: npx devflow-kit@latest init');
    expect(stripAnsi(result!.text)).toBe(result!.raw);
  });

  it('shows nothing when the installed version is the newest', async () => {
    const devflowDir = await installedWithLatest('3.12.1', '3.12.1');
    expect(await versionBadge(makeCtx({ devflowDir }))).toBeNull();
  });
});
