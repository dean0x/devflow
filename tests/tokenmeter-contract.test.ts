import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import { forecastFrom } from '@dean0x/tokenmeter/dist/analysis.js';
import { readHud } from '@dean0x/tokenmeter/dist/hud.js';
import { writeLimitsState, writeProviderLimits } from '@dean0x/tokenmeter/dist/limits-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTokenmeterState, resolvePackageBin } from '../src/core/tokenmeter-bin.js';
import { stripAnsi } from '../src/hud/colors.js';
import { forecastPercentText, parseWeekPoint, weekForecastFrom } from '../src/hud/components/week-forecast.js';
import { render } from '../src/hud/render.js';
import { gatherTokenmeterReading } from '../src/hud/tokenmeter.js';
import { assertTempHome } from './setup/home-isolation.js';

// Both Codex cases took 744 ms total in isolation. Allow a 7 s Node start stall per process.
const CHILD_DEADLINE_MS = 10_000;
// The app-server case starts the refresher and two fake Codex processes in sequence.
const REFRESH_TIMEOUT_MS = 30_000;
const TEST_TIMEOUT_MS = 55_000;
let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'tokenmeter-contract-')));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

const quoteSh = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

async function installFakeCodex(binDir: string): Promise<string> {
  const codex = join(binDir, 'codex');
  const record = join(binDir, 'record.cjs');
  await mkdir(binDir, { mode: 0o700 });
  await writeFile(codex, `#!/bin/sh\nexec ${quoteSh(process.execPath)} ${quoteSh(record)} "$0" "$@"\n`, { mode: 0o700 });
  await writeFile(record, `
    const { appendFileSync } = require('node:fs');
    const { join } = require('node:path');
    const [, , path, arg] = process.argv;
    appendFileSync(join(__dirname, 'invocations.jsonl'), JSON.stringify({
      path, arg, home: process.env.HOME, lookupPath: process.env.PATH,
      hasCodexHome: Object.hasOwn(process.env, 'CODEX_HOME'),
    }) + '\\n');
    if (arg === '--version') process.stdout.write('codex-cli 0.165.0\\n');
  `, { mode: 0o600 });
  // macOS checks a new executable at its first start. This can take longer than the 2 s that tokenmeter
  // gives `codex --version`. Complete one start here, then remove its record.
  const first = spawnSync(codex, ['--version'], {
    env: { HOME: root, PATH: binDir }, cwd: root, encoding: 'utf-8', timeout: CHILD_DEADLINE_MS,
  });
  expect(first.error).toBeUndefined();
  expect(first.status).toBe(0);
  await rm(join(binDir, 'invocations.jsonl'));
  return codex;
}

async function waitForRefresh(dataDir: string): Promise<void> {
  await vi.waitFor(() => {
    // The detached refresher writes state under this lock. Check state first to
    // distinguish completion from a child that has not acquired the lock yet.
    expect(existsSync(join(dataDir, 'refresh-state.json'))).toBe(true);
    expect(existsSync(join(dataDir, 'refresh.lock'))).toBe(false);
  }, { interval: 25, timeout: REFRESH_TIMEOUT_MS });
}

async function runContract(setting: 'off' | 'on') {
  const binDir = join(root, 'bin');
  const home = join(root, 'home');
  const devflowDir = join(home, '.devflow');
  const dataDir = join(root, 'data');
  const codex = await installFakeCodex(binDir);
  await mkdir(devflowDir, { recursive: true, mode: 0o700 });
  await mkdir(dataDir, { mode: 0o700 });
  await writeFile(join(dataDir, 'config.json'), JSON.stringify({ version: 1, app_server: setting }), { mode: 0o600 });
  expect(await installTokenmeterState(devflowDir)).toMatchObject({ ok: true });
  vi.stubEnv('PATH', binDir);
  vi.stubEnv('HOME', home);
  vi.stubEnv('CODEX_HOME', undefined);
  vi.stubEnv('TOKENMETER_DATA_DIR', dataDir);

  const at = Date.now() - 90_000; // Old enough to start a refresh, recent enough to keep.
  const resetsAt = at + 3_600_000;
  await writeFile(join(dataDir, 'quota-latest.json'), JSON.stringify({
    version: 1,
    claude: {},
    codex: { five_hour: { usedPercent: 47.5, resetsAt, at, src: 'rollouts', reached: true } },
  }), { mode: 0o600 });

  const { codex: usage } = await gatherTokenmeterReading(devflowDir, Date.now(), { deadlineMs: CHILD_DEADLINE_MS });
  expect(usage).toEqual({
    observedAt: at,
    limitReached: 'reached',
    windows: [{ minutes: 300, usedPercent: 47.5, resetsAt: Math.floor(resetsAt / 1000) }],
  });

  await waitForRefresh(dataDir);
  const state: unknown = JSON.parse(await readFile(join(dataDir, 'refresh-state.json'), 'utf-8'));
  return { state, marker: join(binDir, 'invocations.jsonl'), codex, home, binDir };
}

function seedGemini(dataDir: string): void {
  const at = Date.now();
  expect(writeProviderLimits(dataDir, { gemini: { good_at: at, windows: [
    { pool: 'gemini', window: 'five_hour', unit: 'percent', pct: 37, over: false, at, resets_at: at + 3_600_000 },
  ] } })).toEqual({ ok: true, value: { gemini: 'ok' } });
  // Tokenmeter 0.9.0 requires a matching successful attempt. It waits five minutes between attempts.
  expect(writeLimitsState(dataDir, { gemini: { attempt_at: at, outcome: 'ok', next_at: at + 300_000 } }))
    .toEqual({ ok: true, value: null });
}

// The real npm bin runs via the HUD client. Only Codex is a test double.
describe.skipIf(process.platform === 'win32')('pinned tokenmeter HUD contract', { timeout: TEST_TIMEOUT_MS }, () => {
  it('accepts the rollout reading and starts no Codex process with app_server off', async () => {
    const { state, marker } = await runContract('off');
    expect(state).toMatchObject({ codexFound: true, outcome: 'off' });
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reports the released provider rows and renders a fresh Gemini reading', async () => {
    const bin = await resolvePackageBin('@dean0x/tokenmeter', 'tokenmeter');
    if (!bin.ok) assert.fail(bin.error);
    assertTempHome(root);
    const devflowDir = join(root, '.devflow');
    const dataDir = join(root, 'data');
    await mkdir(devflowDir, { mode: 0o700 });
    await mkdir(dataDir, { mode: 0o700 });
    const configPath = join(dataDir, 'config.json');
    const switches = { version: 1, app_server: 'off', gemini_limits: 'off', kimi_limits: 'off', cursor_limits: 'off' };
    await writeFile(configPath, JSON.stringify(switches), { mode: 0o600 });
    expect(await installTokenmeterState(devflowDir)).toEqual({ ok: true, value: {} });

    // No real provider commands or credentials are available to the bin.
    const env = { HOME: root, PATH: root, TOKENMETER_DATA_DIR: dataDir };
    const child = spawnSync(process.execPath, [bin.value.binPath, 'hud'], {
      env, cwd: root, encoding: 'utf-8', timeout: CHILD_DEADLINE_MS,
    });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
    expect(child.stderr).toBe('');
    await waitForRefresh(dataDir);

    const raw: unknown = JSON.parse(child.stdout);
    expect(raw).toHaveProperty('data.providers', expect.any(Array));
    expect(raw).toMatchObject({
      schema: 'tokenmeter.v1', ok: true,
      data: {
        hud: 1, codex: null,
        providers: [
          { id: 'codex', state: 'unknown', reason: 'missing', plan: 'other', windows: [] },
          { id: 'gemini', state: 'unknown', reason: 'off', plan: 'other', windows: [] },
          { id: 'kimi', state: 'unknown', reason: 'off', plan: 'other', windows: [] },
        ],
      },
    });

    await writeFile(configPath, JSON.stringify({ ...switches, gemini_limits: 'on' }), { mode: 0o600 });
    seedGemini(dataDir);
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    vi.stubEnv('CODEX_HOME', undefined);
    // Check the same refresh gate the bin uses, without a detached child.
    const launch = vi.fn();
    readHud(bin.value.binPath, launch);
    expect(launch).not.toHaveBeenCalled();

    const reading = await gatherTokenmeterReading(devflowDir, Date.now(), { deadlineMs: CHILD_DEADLINE_MS });
    const output = await render({
      stdin: { model: { display_name: 'Contract model' } },
      git: null, transcript: null, usage: null, codexUsage: reading.codex, providerLimits: reading.limits,
      configCounts: null, curationCounts: null, costHistory: null, sessionStartTime: null,
      config: { enabled: true, detail: false, components: ['codexQuota', 'limitQuota', 'model'] },
      devflowDir, terminalWidth: 99,
    });
    expect(stripAnsi(output)).toBe('Gemini 5h ███░░░░░ 37%\nContract model');
  });

  it('runs the resolved Codex with an isolated environment with app_server on', async () => {
    const { state, marker, codex, home, binDir } = await runContract('on');
    expect(state).toMatchObject({ codexFound: true });
    const calls: unknown[] = (await readFile(marker, 'utf-8')).trimEnd().split('\n')
      .map((line): unknown => JSON.parse(line));
    const expected = { path: codex, home, lookupPath: binDir, hasCodexHome: false };
    expect(calls).toEqual([
      { ...expected, arg: '--version' },
      { ...expected, arg: 'app-server' },
    ]);
  });
});

describe.skipIf(process.platform === 'win32')('pinned tokenmeter week forecast contract', { timeout: TEST_TIMEOUT_MS }, () => {
  const hourMs = 3_600_000;
  const nowMs = 1_800_000_000_000;
  const startLimitReset = nowMs + 163 * hourMs - 144_000;
  const midweekReset = nowMs + 84 * hourMs;

  it.each([
    ['one millisecond before the start limit', 1, startLimitReset, nowMs - 1],
    ['at the start limit', 1, startLimitReset, nowMs],
    ['at 0% used', 0, midweekReset, nowMs],
    ['at 100% used', 100, midweekReset, nowMs],
    ['with run-out at reset', 50, midweekReset, nowMs],
    // Run-out is less than half a millisecond after reset, before rounding.
    ['with run-out just after reset', 49.99999998, midweekReset, nowMs],
  ] as const)('matches the tokenmeter forecast values %s', (_label, usedPercent, resetsAtMs, at) => {
    const point = parseWeekPoint({ used_percentage: usedPercent, resets_at: resetsAtMs / 1000 }, at);
    assert(point, 'The HUD must accept the week reading');
    const upstream: { atResetPct: number; runsOutAt: number | null } | null =
      forecastFrom({ usedPercent, resetsAt: resetsAtMs, at });
    expect(weekForecastFrom(point, at)).toEqual(upstream && {
      atResetPct: upstream.atResetPct,
      runsOutAtMs: upstream.runsOutAt,
    });
  });

  it.each([
    ['with no run-out', 40, 84, ' | 80% by reset'],
    ['with a run-out', 80, 82, ' | 156% by reset, runs out in 21h'],
    ['two hours into the week', 40, 166, ''],
    ['above the display cap', 60, 158, ' | >999% by reset, runs out in 6h'],
  ] as const)('matches the HUD forecast %s', async (_label, percent, hoursLeft, expectedSuffix) => {
    const bin = await resolvePackageBin('@dean0x/tokenmeter', 'tokenmeter');
    if (!bin.ok) assert.fail(bin.error);
    const home = await mkdtemp(join(root, 'home-'));
    const dataDir = await realpath(await mkdtemp(join(root, 'data-')));
    assertTempHome(home);
    expect(isAbsolute(dataDir)).toBe(true);
    expect(dataDir.startsWith(root + sep)).toBe(true);

    const nowMs = Date.now();
    const sevenDay = { used_percentage: percent, resets_at: Math.floor((nowMs + hoursLeft * hourMs) / 1000) };
    const child = spawnSync(process.execPath, [bin.value.binPath, 'statusline'], {
      input: JSON.stringify({ rate_limits: { seven_day: sevenDay } }),
      env: { HOME: home, TOKENMETER_DATA_DIR: dataDir },
      cwd: home,
      encoding: 'utf-8',
      timeout: CHILD_DEADLINE_MS,
    });

    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
    expect(child.stderr).toBe('');
    expect(child.stdout.trim()).toBe(`Claude wk ${percent}%${expectedSuffix}`);

    const match = /(\d+|>999)% by reset(?:, runs out in (\d+)h)?/.exec(child.stdout);
    const tokenmeter = match && {
      percent: `${match[1]}%`,
      hours: match[2] === undefined ? undefined : Number(match[2]),
    };
    const point = parseWeekPoint(sevenDay, nowMs);
    assert(point, 'The HUD must accept the week reading');
    const forecast = weekForecastFrom(point, nowMs);
    const hud = forecast && {
      percent: forecastPercentText(forecast.atResetPct),
      hours: forecast.runsOutAtMs === null ? undefined : Math.floor((forecast.runsOutAtMs - nowMs) / hourMs),
    };
    expect(hud).toEqual(tokenmeter);
  });
});
