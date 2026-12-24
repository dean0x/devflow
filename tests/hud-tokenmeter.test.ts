import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeCache } from '../src/core/cache.js';
import { LIMIT_PROVIDER_SPECS, ROUTING_PROVIDERS } from '../src/core/routing-providers.js';
import { stripAnsi } from '../src/hud/colors.js';
import { render } from '../src/hud/render.js';
import { gatherTokenmeterReading } from '../src/hud/tokenmeter.js';
import cursorInput from './fixtures/tokenmeter/hud-cursor-expected.json';

vi.mock('node:child_process', { spy: true });
vi.mock('../src/core/cache.js', { spy: true });

const NOW = 1_800_000_000_000;
// One child took about 33 ms in isolation. Allow for 7 s Node start stalls.
const CHILD_DEADLINE_MS = 10_000;
// Cache expiry tests can start two children in sequence.
const TEST_TIMEOUT_MS = 25_000;
const ROOT = await fs.realpath(tmpdir());
let root: string;
let bin: string;
let cache: string;
let setClock: (now: number) => void;

beforeEach(async () => {
  root = await fs.mkdtemp(join(ROOT, 'hud-tokenmeter-'));
  bin = join(root, 'node_modules', '@dean0x', 'tokenmeter', 'bin', 'tokenmeter.cjs');
  cache = join(root, 'cache', 'tokenmeter-hud.json');
  vi.clearAllMocks();
  // The package fixture uses owner-only modes, independent of a permissive umask.
  await fs.mkdir(dirname(bin), { recursive: true, mode: 0o700 });
  await fs.mkdir(join(dirname(dirname(bin)), 'dist'), { mode: 0o700 });
  await fs.writeFile(join(root, 'tokenmeter.json'), JSON.stringify({ version: 1, binPath: bin }), { mode: 0o600 });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW);
  setClock = (now) => { clock.mockReturnValue(now); };
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

function windowOf(minutes = 300, at = NOW) {
  return { window_minutes: minutes, pct: 47.5, resets_at: NOW + 600_123, at, source: 'rollouts' };
}

const envelope = (at = NOW, windows: readonly unknown[] = [windowOf(300, at)], reached: unknown = true) => ({
  schema: 'tokenmeter.v1', ok: true, data: { hud: 1, codex: { at, limit_reached: reached, windows } },
});
const window = { minutes: 300, usedPercent: 47.5, resetsAt: NOW / 1000 + 600 };
const usage = { windows: [window], limitReached: 'reached', observedAt: NOW };
const noCodex = { schema: 'tokenmeter.v1', ok: true, data: { hud: 1, codex: null } };

async function stub(output: unknown, before = ''): Promise<string> {
  const text = typeof output === 'string' ? output : JSON.stringify(output);
  await fs.writeFile(bin, `${before}\nprocess.stdout.write(${JSON.stringify(text)});`, { mode: 0o600 });
  return text;
}

const gather = async (waitForCache = true) =>
  (await gatherTokenmeterReading(root, Date.now(), { deadlineMs: CHILD_DEADLINE_MS, waitForCache })).codex;

async function renderHud(waitForCache = true): Promise<string> {
  return render({
    stdin: { model: { display_name: 'HUD test model' } },
    git: null, transcript: null, usage: null, codexUsage: await gather(waitForCache),
    configCounts: null, curationCounts: null, costHistory: null, sessionStartTime: null,
    config: { enabled: true, detail: false, components: ['model', 'codexQuota'] },
    devflowDir: root, terminalWidth: 120,
  });
}

describe.skipIf(process.getuid === undefined)('tokenmeter HUD client', { timeout: TEST_TIMEOUT_MS }, () => {
  it('accepts a reading that arrives after the default 700 ms deadline', async () => {
    await fs.writeFile(bin, `
      setTimeout(() => process.stdout.write(${JSON.stringify(JSON.stringify(envelope()))}), 750);
    `, { mode: 0o600 });
    expect(await gather()).toEqual(usage);
  });

  it('maps rollout windows to the HUD with the reading time and the reached flag', async () => {
    await stub(envelope(NOW, [windowOf(), windowOf(10080, NOW - 1000)]));
    expect(await gather()).toEqual({ ...usage, windows: [window, { ...window, minutes: 10080 }] });
  });

  it('renders the rollout quota, its age, and a red marker before reset', async () => {
    await stub(envelope(NOW - 3 * 3_600_000));
    const output = await renderHud();
    expect(stripAnsi(output)).toMatch(/^Codex 5h .{8} 48% \(10m\) limited · data 3h old\nHUD test model$/);
    expect(output).toContain('\x1b[31mlimited');
  });

  it('renders the rest of the HUD when Codex data is absent', async () => {
    await stub(noCodex);
    expect(stripAnsi(await renderHud())).toBe('HUD test model');
  });

  it('passes only the intended environment and closes stdin without data', async () => {
    const home = homedir();
    const shared = join(root, 'shared');
    await fs.mkdir(shared);
    await fs.chmod(shared, 0o777);
    const env = {
      HOME: home, PATH: dirname(bin), TMPDIR: root, LANG: 'C', LC_ALL: 'C',
      TOKENMETER_DATA_DIR: root, XDG_STATE_HOME: root, CODEX_HOME: root,
      HTTP_PROXY: 'proxy', HTTPS_PROXY: 'proxy', NO_PROXY: 'none', ALL_PROXY: 'proxy',
      http_proxy: 'proxy', https_proxy: 'proxy', no_proxy: 'none', all_proxy: 'proxy',
      SSL_CERT_FILE: 'ca-file', SSL_CERT_DIR: 'ca-dir',
    };
    for (const [key, val] of Object.entries(env)) vi.stubEnv(key, val);
    vi.stubEnv('PATH', [dirname(bin), '', '.', shared, join(root, 'missing'), dirname(bin)].join(delimiter));
    vi.stubEnv('NODE_OPTIONS', '--no-warnings');
    vi.stubEnv('TEST_UNRELATED', 'not for the child');
    const marker = join(root, 'invocation.json');
    await stub(envelope(), `
      const stdin = require('node:fs').readFileSync(0, 'utf8');
      const env = { ...process.env };
      // macOS adds this value at process start, outside the caller's env.
      if (process.platform === 'darwin') delete env.__CF_USER_TEXT_ENCODING;
      require('node:fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({
        cwd: process.cwd(), args: process.argv.slice(2), env, stdin,
      }));
    `);
    expect(await gather()).toEqual(usage);
    expect(JSON.parse(await fs.readFile(marker, 'utf8'))).toEqual({ cwd: await fs.realpath(home), args: ['hud'], env, stdin: '' });
  });

  it('kills and reaps a slow child even when it ignores SIGTERM', async () => {
    const marker = join(root, 'pid');
    await fs.writeFile(bin, `
      process.on('SIGTERM', () => undefined);
      require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid));
      setTimeout(() => process.stdout.write(${JSON.stringify(JSON.stringify(envelope()))}), 3000);
    `, { mode: 0o600 });

    expect((await gatherTokenmeterReading(root)).codex).toBeNull();
    expect(execFile).toHaveBeenCalledWith(process.execPath, [bin, 'hud'],
      expect.objectContaining({ timeout: 700 }), expect.any(Function));
    const pidText = await fs.readFile(marker, 'utf8').catch(() => '');
    expect(pidText, 'the child must start before the default deadline').toMatch(/^[1-9]\d+$/);
    const pid = Number(pidText);
    expect(pid).toBeGreaterThan(1);
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  });

  it('says that the tool was late, also on the draws that use the cache', async () => {
    await fs.writeFile(bin, 'setTimeout(() => undefined, 3000);', { mode: 0o600 });
    const late = { codex: null, limits: [], timedOut: true };
    expect(await gatherTokenmeterReading(root, NOW, { deadlineMs: 50 })).toEqual(late);
    expect(await gatherTokenmeterReading(root, NOW, { deadlineMs: 50 })).toEqual(late);
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['non-JSON', 'not JSON'],
    ['empty stdout', ''],
    ['wrong schema', { ...envelope(), schema: 'tokenmeter.v2' }],
    ['ok false', { ...envelope(), ok: false }],
    ['hud version 2', { ...envelope(), data: { ...envelope().data, hud: 2 } }],
    ['non-boolean limit flag', envelope(NOW, [windowOf()], 'true')],
    ['missing windows', { ...envelope(), data: { hud: 1, codex: { at: NOW, limit_reached: false } } }],
    ['non-numeric window length', envelope(NOW, [{ ...windowOf(), window_minutes: '300' }])],
    ['percent 101', envelope(NOW, [windowOf(), { ...windowOf(10080), pct: 101 }])],
    ['fractional reset time', envelope(NOW, [{ ...windowOf(), resets_at: NOW + 0.5 }])],
    ['future quota time', envelope(NOW + 300_001, [windowOf()])],
    ['future window time', envelope(NOW, [windowOf(300, NOW + 300_001)])],
    ['duplicate length', envelope(NOW, [windowOf(), windowOf()])],
    ['no supported window', envelope(NOW, [windowOf(60)])],
  ])('treats %s as absence', async (_name, output) => {
    const text = await stub(output);
    const parse = vi.spyOn(JSON, 'parse');
    expect(await gather()).toBeNull();
    expect(parse).toHaveBeenCalledWith(text);
    expect(JSON.parse(await fs.readFile(cache, 'utf8')).data).toEqual({ usage: null });
  });

  it('rejects output above the byte cap before it parses JSON', async () => {
    const text = await stub(JSON.stringify(envelope()) + ' '.repeat(16_384));
    const parse = vi.spyOn(JSON, 'parse');
    const result = gather();
    const child = vi.mocked(execFile).mock.results[0]?.value;
    let bytes = 0;
    child?.stdout?.on('data', (chunk: Buffer) => { bytes += chunk.length; });

    expect(await result).toBeNull();
    expect(bytes).toBeGreaterThan(16_384);
    expect(parse).not.toHaveBeenCalledWith(text);
  });

  it('treats a non-zero exit with otherwise valid stdout as absence', async () => {
    await stub(envelope(), 'process.exitCode = 1;');
    expect(await gather()).toBeNull();
    expect(vi.mocked(execFile).mock.results[0]?.value?.exitCode).toBe(1);
  });

  it('drops unsupported windows and extra keys before it writes the cache', async () => {
    const { data, ...head } = envelope(NOW, [windowOf(60), { ...windowOf(), extra: 'window' }], false);
    await stub({
      ...head, extra: 'envelope', data: { ...data, extra: 'data', codex: { ...data.codex, extra: 'quota' } },
    });
    expect(await gather()).toEqual({ ...usage, limitReached: null });
    expect(JSON.parse(await fs.readFile(cache, 'utf8')).data).toEqual({ usage: { ...usage, limitReached: null } });
  });

  it('does not use a saved bin that fails validation', async () => {
    await stub(envelope());
    await fs.chmod(bin, 0o666);
    expect(await gather()).toBeNull();
  });

  it('caches absence when the state file is missing', async () => {
    await fs.unlink(join(root, 'tokenmeter.json'));
    expect(await gather()).toBeNull();
    expect(JSON.parse(await fs.readFile(cache, 'utf8')).data).toEqual({ usage: null });
  });

  it.each([
    ['fresh', NOW - 59_999, 30_000],
    ['near stale', NOW - 60_000, 5_000],
    ['at the cutoff minus one millisecond', NOW - 599_999, 1],
    ['stale', NOW - 600_000, 30_000],
  ])('reuses a %s reading until its cache expires', async (_name, at, ttl) => {
    const initial = { ...usage, observedAt: at };
    await stub(envelope(at));
    expect(await gather()).toEqual(initial);
    await stub(noCodex);
    setClock(NOW + ttl - 1);
    expect(await gather()).toEqual(initial);
    setClock(NOW + ttl);
    expect(await gather()).toBeNull();
  });

  it('reuses an explicit absence for 30 seconds', async () => {
    await stub(noCodex);
    expect(await gather()).toBeNull();
    await stub(envelope());
    setClock(NOW + 29_999);
    expect(await gather()).toBeNull();
    setClock(NOW + 30_000);
    expect(await gather()).toEqual(usage);
  });

  it.each(['oversize', 'linked'])('fetches again for a valid but %s cache entry', async (kind) => {
    await fs.mkdir(dirname(cache));
    const absent = JSON.stringify({ timestamp: NOW, ttl: 30_000, data: { usage: null } });
    if (kind === 'oversize') {
      await fs.writeFile(cache, absent.padEnd(2 * 1024 * 1024 + 1, ' '));
    } else {
      const other = join(root, 'other.json');
      await fs.writeFile(other, absent);
      await fs.symlink(other, cache);
    }
    await stub(envelope());
    expect(await gather()).toEqual(usage);
  });

  const week = { ...window, minutes: 10080 };
  it.each([
    ['an invalid limit label', { limitReached: 'unexpected' }],
    ['no windows', { windows: [] }],
    ['too many windows', { windows: [window, week, week] }],
    ['an unsupported length', { windows: [{ ...window, minutes: 60 }] }],
    ['windows out of order', { windows: [week, window] }],
    ['a negative percentage', { windows: [{ ...window, usedPercent: -1 }] }],
    ['a percentage above 100', { windows: [{ ...window, usedPercent: 101 }] }],
    ['a fractional reset time', { windows: [{ ...window, resetsAt: window.resetsAt + 0.5 }] }],
    ['a negative reset time', { windows: [{ ...window, resetsAt: -1 }] }],
    ['a reset time too large to convert to milliseconds', {
      windows: [{ ...window, resetsAt: Math.floor(Number.MAX_SAFE_INTEGER / 1000) + 1 }],
    }],
    ['a future reading time', { observedAt: NOW + 300_001 }],
  ])('fetches a new reading when fresh cache data has %s', async (_name, override) => {
    await writeCache(dirname(cache), 'tokenmeter-hud', {
      usage: { ...usage, observedAt: NOW - 1000, ...override },
    }, 30_000, NOW);
    expect(await fs.readFile(cache, 'utf8')).not.toBe('');
    await stub(envelope());
    expect(await gather()).toEqual(usage);
  });

  it('renders while the cache write stays pending when waitForCache is false', async () => {
    // Use an absent bin so this test controls the only asynchronous boundary.
    let releaseWrite: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { releaseWrite = resolve; });
    const write = vi.mocked(writeCache).mockReturnValueOnce(pending);
    let output: string | undefined;
    const rendered = renderHud(false).then((line) => { output = stripAnsi(line); });
    try {
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      expect(write).toHaveBeenCalledTimes(1);
      expect(output).toBe('HUD test model');
    } finally {
      releaseWrite();
      await rendered;
    }
  });
});

describe.skipIf(process.getuid === undefined)('tokenmeter provider limits', { timeout: TEST_TIMEOUT_MS }, () => {
  const FIXTURE_NOW = 1_793_707_200_000;
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const SLACK = 300_000;
  const loadProviders = async () => (await import('./fixtures/tokenmeter/hud-providers.json')).default;
  const loadKimi = async () => (await import('./fixtures/tokenmeter/hud-kimi.json')).default;
  const rawWindow = { window: 'five_hour', pool: 'gemini', unit: 'percent', pct: 25, at: NOW, resets_at: NOW + HOUR, over: false };
  const gemini = { id: 'gemini', state: 'known', last_good_at: NOW, windows: [rawWindow] };
  const mainMonth = { ...rawWindow, window: 'month', pool: 'main', pct: 50 };
  const kimi = { ...gemini, id: 'kimi', windows: [mainMonth] };
  const normalizedWindow = { kind: 'five_hour', pool: 'gemini', usedPercent: 25, resetsAt: (NOW + HOUR) / 1000, limited: false, sampledAt: NOW } as const;
  const normalized = { id: 'gemini', observedAt: NOW, windows: [normalizedWindow] } as const;
  const kimiKinds = ['five_hour', 'week', 'month'] as const;
  const kimiPools = ['main', 'code', 'other'] as const;
  const normalizedKimiWindows = kimiKinds.flatMap(kind => kimiPools.map(pool => ({ ...normalizedWindow, kind, pool })));
  const GEMINI_LINE = 'Gemini 5h ██░░░░░░ 25% (1h)';
  const CODEX_LINE = 'Codex 5h ████░░░░ 48% (10m) limited';
  const withProviders = (providers: unknown) => ({ ...envelope(), data: { ...envelope().data, providers } });
  const gatherReading = () => gatherTokenmeterReading(root, Date.now(), { deadlineMs: CHILD_DEADLINE_MS });
  const renderReading = async () => {
    const { codex, limits } = await gatherReading();
    return render({
      stdin: {}, git: null, transcript: null, usage: null, codexUsage: codex, providerLimits: limits,
      configCounts: null, curationCounts: null, costHistory: null, sessionStartTime: null,
      config: { enabled: true, detail: false, components: ['codexQuota', 'limitQuota'] },
      devflowDir: root, terminalWidth: 120,
    });
  };

  it.each([[envelope(), usage], [noCodex, null]])('preserves legacy cache bytes without providers', async (input, expected) => {
    await stub(input);
    expect(await gatherReading()).toEqual({ codex: expected, limits: [] });
    expect(await fs.readFile(cache, 'utf8')).toBe(JSON.stringify({ data: { usage: expected }, timestamp: NOW, ttl: 30_000 }));
    expect(stripAnsi(await renderReading())).toBe(expected ? CODEX_LINE : '');
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it('renders a line for every provider the parser accepts', async () => {
    const rows = Object.entries(LIMIT_PROVIDER_SPECS).map(([id, spec]) => {
      const [window] = spec.kinds;
      const pool = spec.pools.find(candidate => candidate.kind === undefined || candidate.kind === window);
      assert(window !== undefined && pool !== undefined, `a supported window and pool for ${id}`);
      return { ...gemini, id, windows: [{ ...rawWindow, window, pool: pool.id, unit: pool.unit ?? 'percent' }] };
    });
    expect(rows.length).toBeGreaterThan(0);
    await stub(withProviders(rows));
    const { limits } = await gatherReading();
    expect(limits.map(row => row.id)).toEqual(rows.map(row => row.id));
    expect(stripAnsi(await renderReading()).split('\n').slice(1)).toEqual(
      limits.map(row => expect.stringContaining(`${ROUTING_PROVIDERS[row.id].label} `)),
    );
  });

  // The two contract fixtures come from tokenmeter commit c932fd6.
  it('renders Codex and the two Gemini windows from hud-providers', async () => {
    setClock(FIXTURE_NOW);
    await stub(await loadProviders());
    expect(stripAnsi(await renderReading()).split('\n')).toEqual([
      'Codex 5h █░░░░░░░ 18% (2h) · 7d ███░░░░░ 42% (3d)',
      'Gemini 5h ██░░░░░░ 25% (2h) · 7d ██░░░░░░ 25% (3d)',
    ]);
    expect(execFile).toHaveBeenCalledExactlyOnceWith(process.execPath, [bin, 'hud'], expect.any(Object), expect.any(Function));
  });

  it('renders the Kimi code pool when it has the highest month percent', async () => {
    setClock(FIXTURE_NOW);
    await stub(await loadKimi());
    expect(stripAnsi(await renderReading()).split('\n').at(-1)).toBe(
      'Kimi 5h ██░░░░░░ 25% (2h) · 7d ████░░░░ 50% (3d) · 1mo ████████ 100% (28d) limited',
    );
  });

  it.each([
    ['hud-providers', loadProviders, ['gemini'], /^Gemini 5h /m],
    ['hud-kimi', loadKimi, ['gemini', 'kimi'], /^Kimi 5h /m],
  ] as const)('omits Cursor quota for tokenmeter 0.9.0 %s', async (_name, load, expectedIds, providerLine) => {
    setClock(FIXTURE_NOW);
    await stub(await load());

    expect((await gatherReading()).limits.map(row => row.id)).toEqual(expectedIds);
    const output = stripAnsi(await renderReading());
    expect(output).toMatch(providerLine);
    expect(output).not.toMatch(/^Cursor (?:5h|7d|1mo) /m);
  });

  it('uses the primary pool countdown when the fixture month percents tie', async () => {
    setClock(FIXTURE_NOW);
    const input = await loadKimi();
    const providers = input.data.providers.map(row => row.id !== 'kimi' ? row : {
      ...row, windows: row.windows.map(w => w.pool === 'code' ? { ...w, pct: 75, resets_at: w.resets_at + DAY } : w),
    });
    await stub({ ...input, data: { ...input.data, providers } });
    expect(stripAnsi(await renderReading()).split('\n').at(-1)).toContain('1mo ██████░░ 75% (28d)');
  });

  it.each([
    ...['codex', 'claude', 'constructor', 'toString', '__proto__'].map(id => [id, { ...gemini, id }] as const),
    ['an unknown state', { ...gemini, state: 'unknown' }],
    ['no windows', { ...gemini, windows: [] }],
    ['only reset windows', { ...gemini, windows: [{ ...rawWindow, at: NOW - HOUR, resets_at: NOW }] }],
    ['a 600 s old reading', { ...gemini, last_good_at: NOW - 600_000 }],
  ] as const)('shows no quota for %s', async (_name, row) => {
    await stub(withProviders([row]));
    expect(stripAnsi(await renderReading())).toBe(CODEX_LINE);
  });

  it('keeps Gemini with null Codex and reuses it when the child is unavailable', async () => {
    await stub({ ...noCodex, data: { ...noCodex.data, providers: [gemini] } });
    expect(stripAnsi(await renderReading())).toBe(GEMINI_LINE);
    await fs.unlink(bin);
    expect(await gatherReading()).toEqual({ codex: null, limits: [normalized] });
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a bad state', { ...kimi, state: 'stale' }],
    ['a bad window record', { ...kimi, windows: [mainMonth, null] }],
    ['a bad tuple field', { ...kimi, windows: [mainMonth, { ...mainMonth, unit: null }] }],
    ['a bad percent', { ...kimi, windows: [mainMonth, { ...mainMonth, pool: 'code', pct: 101 }] }],
    ['a non-boolean over flag', { ...kimi, windows: [mainMonth, { ...mainMonth, pool: 'code', over: 'false' }] }],
    ['a duplicate candidate', { ...kimi, windows: [mainMonth, mainMonth] }],
    ['too many raw windows', { ...kimi, windows: [
      ...normalizedKimiWindows.slice(0, 8).map(({ kind: window, pool }) => ({ ...mainMonth, window, pool })),
      // The parser skips this kind. Only the raw list exceeds the cap.
      { ...mainMonth, window: 'day' },
    ] }],
    ['a future row time', { ...kimi, last_good_at: NOW + SLACK + 1 }],
    ['a future window time', { ...kimi, windows: [{ ...mainMonth, at: NOW + SLACK + 1 }] }],
    ['a fractional reset', { ...kimi, windows: [{ ...mainMonth, resets_at: NOW + HOUR + 0.5 }] }],
  ])('hides only Kimi with %s', async (_name, row) => {
    await stub(withProviders([row, gemini]));
    expect(await gatherReading()).toEqual({ codex: usage, limits: [normalized] });
  });

  it('drops both rows for a duplicate known provider id', async () => {
    await stub(withProviders([kimi, gemini, { ...kimi, windows: [{ ...mainMonth, pct: 60 }] }]));
    expect(await gatherReading()).toEqual({ codex: usage, limits: [normalized] });
  });

  it.each([['not an array', { gemini }], ['over 8 rows', [gemini, ...Array(8).fill(null)]]])(
    'keeps Codex when providers is %s', async (_name, providers) => {
      await stub(withProviders(providers));
      expect(await gatherReading()).toEqual({ codex: usage, limits: [] });
      expect(await fs.readFile(cache, 'utf8')).toContain(`"data":${JSON.stringify({ usage })},`);
    },
  );

  it('keeps Gemini when the Codex object is malformed', async () => {
    const input = withProviders([gemini]);
    await stub({ ...input, data: { ...input.data, codex: {} } });
    expect(await gatherReading()).toEqual({ codex: null, limits: [normalized] });
  });

  it.each([
    { schema: 'tokenmeter.v2' }, { ok: false }, { data: { ...withProviders([gemini]).data, hud: 2 } },
  ])('rejects both parts for an invalid envelope: %j', async (override) => {
    await stub({ ...withProviders([gemini]), ...override });
    expect(await gatherReading()).toEqual({ codex: null, limits: [] });
  });

  it.each([
    ['five_hour', 5 * HOUR + SLACK], ['week', 8 * DAY], ['month', 31 * DAY + SLACK],
  ])('measures the %s reset bound from the window time, not the row time or now', async (kind, horizon) => {
    const at = NOW - 2000;
    const edge = { ...mainMonth, window: kind, at, resets_at: at + horizon };
    const onePast = { ...edge, resets_at: edge.resets_at + 1 };
    await stub(withProviders([{ ...kimi, windows: [edge] }]));
    expect((await gatherReading()).limits).toEqual([{ id: 'kimi', observedAt: NOW, windows: [
      { kind, pool: 'main', usedPercent: 50, resetsAt: edge.resets_at / 1000, limited: false, sampledAt: at },
    ] }]);
    await fs.unlink(cache);
    await stub(withProviders([{ ...kimi, windows: [onePast] }]));
    expect((await gatherReading()).limits).toEqual([]);
  });

  // This expected-shape fixture comes from the tokenmeter Cursor plan, not a released golden.
  const [cursor] = cursorInput.data.providers;
  const [included, spend] = cursor.windows;
  const cursorWeek = { ...included, window: 'week', window_minutes: 10080, resets_at: FIXTURE_NOW + 3 * DAY };
  const CURSOR_MONTH_LINE = 'Cursor 1mo ███░░░░░ 43% (20d)';
  const CURSOR_WEEK_LINE = 'Cursor 7d ███░░░░░ 43% (3d)';
  const withCursorWindows = (windows: readonly unknown[]) => ({
    ...cursorInput, data: { ...cursorInput.data, providers: [{ ...cursor, windows }] },
  });

  it('renders the fixture month with the higher percent', async () => {
    setClock(FIXTURE_NOW);
    await stub(cursorInput);
    expect(stripAnsi(await renderReading()).split('\n').at(-1)).toBe(CURSOR_MONTH_LINE);
  });

  it('ignores cents and window minutes without losing the spend window', async () => {
    setClock(FIXTURE_NOW);
    await stub(withCursorWindows([spend]));
    const clean = await renderReading();
    expect(stripAnsi(clean).split('\n').at(-1)).toBe('Cursor 1mo ██░░░░░░ 25% (20d)');

    await fs.unlink(cache);
    const marker = '\x1b[31m\x07\r\nIGNORED_FIELD';
    await stub(withCursorWindows([{ ...spend, used_cents: marker, limit_cents: marker, window_minutes: marker }]));
    expect(await renderReading()).toBe(clean);
  });

  it('shows Cursor week and month after Kimi from tokenmeter row order, even on a cache hit', async () => {
    setClock(FIXTURE_NOW);
    const input = await loadKimi();
    const [codexRow, geminiRow, kimiRow] = input.data.providers;
    await stub({ ...input, data: { ...input.data, providers: [codexRow, { ...cursor, windows: [cursorWeek, spend] }, geminiRow, kimiRow] } });
    expect((await gatherReading()).limits.map(row => row.id)).toEqual(['gemini', 'kimi', 'cursor']);
    await fs.unlink(bin);
    const lines = stripAnsi(await renderReading()).split('\n');
    expect(lines.map(line => line.split(' ')[0])).toEqual(['Codex', 'Gemini', 'Kimi', 'Cursor']);
    expect(lines[3]).toBe(`${CURSOR_WEEK_LINE} · 1mo ██░░░░░░ 25% (20d)`);
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it('shows included at 100 percent without limited when spend is absent', async () => {
    setClock(FIXTURE_NOW);
    await stub(withCursorWindows([{ ...included, pct: 100 }]));
    expect(stripAnsi(await renderReading()).split('\n').at(-1)).toBe('Cursor 1mo ████████ 100% (20d)');
  });

  it.each([
    ['has over true below the included percent', { ...spend, over: true }, `${CURSOR_MONTH_LINE} limited`],
    ['reaches 100 percent', { ...spend, pct: 100 }, 'Cursor 1mo ████████ 100% (20d) limited'],
  ] as const)('shows limited when spend %s', async (_name, window, expected) => {
    setClock(FIXTURE_NOW);
    await stub(withCursorWindows([included, window]));
    expect(stripAnsi(await renderReading()).split('\n').at(-1)).toBe(expected);
  });

  it.each([
    ['five_hour', { ...cursorWeek, window: 'five_hour', pct: null }],
    ['the old main pool', { ...cursorWeek, pool: 'main', pct: null }],
    ['an included window with the usd unit', { ...included, unit: 'usd', pct: null }],
    ['a spend window with the percent unit', { ...spend, unit: 'percent', pct: null }],
    ['a weekly spend window', { ...spend, window: 'week', pct: null }],
  ] as const)('skips only the unsupported Cursor window for %s', async (_name, window) => {
    setClock(FIXTURE_NOW);
    await stub(withCursorWindows([cursorWeek, window]));
    expect(stripAnsi(await renderReading()).split('\n').at(-1)).toBe(CURSOR_WEEK_LINE);
  });

  it('shows no Cursor line when the switch is off', async () => {
    await stub(withProviders([{ ...cursor, state: 'unknown', reason: 'off', last_good_at: null, windows: [] }, gemini]));
    expect(stripAnsi(await renderReading())).toBe(`${CODEX_LINE}\n${GEMINI_LINE}`);
  });

  it('hides only Cursor when a supported Cursor window is malformed', async () => {
    await stub(withProviders([{ ...cursor, last_good_at: NOW, windows: [
      { ...cursorWeek, at: NOW, resets_at: NOW + 3 * DAY },
      { ...spend, at: NOW, resets_at: NOW + DAY, pct: null },
    ] }, gemini]));
    expect(await gatherReading()).toEqual({ codex: usage, limits: [normalized] });
  });

  it('does not pass controls in ignored or rejected fields to the terminal', async () => {
    const marker = '\x1b[31m\x07\r\nFIELD_MARKER';
    await stub(withProviders([gemini]));
    const clean = await renderReading();
    expect(stripAnsi(clean)).toBe(`${CODEX_LINE}\n${GEMINI_LINE}`);
    await fs.unlink(cache);
    await stub(withProviders([{ ...gemini, reason: marker }, { ...kimi, windows: [{ ...mainMonth, pct: marker }] }]));
    expect(await renderReading()).toBe(clean);
  });

  it('reads a usage-only cache entry without running the child', async () => {
    await writeCache(dirname(cache), 'tokenmeter-hud', { usage }, 30_000, NOW);
    expect(await gatherReading()).toEqual({ codex: usage, limits: [] });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('keeps the usage key when the cache entry also has provider limits', async () => {
    await stub(withProviders([gemini]));
    expect(await gatherReading()).toEqual({ codex: usage, limits: [normalized] });
    const entry = await fs.readFile(cache, 'utf8');
    expect(entry).toBe(JSON.stringify({ data: { usage, limits: [normalized] }, timestamp: NOW, ttl: 30_000 }));
  });

  it.each([
    ['null limits', null],
    ['empty limits', []],
    ['too many rows', Array(4).fill(normalized)],
    ['too many windows', [{ ...normalized, id: 'kimi', windows: normalizedKimiWindows }]],
    ['out of order window kinds', [{ ...normalized, id: 'kimi', windows: [
      { ...normalizedWindow, kind: 'week', pool: 'main' },
      { ...normalizedWindow, pool: 'main' },
    ] }]],
    ['duplicate rows', [normalized, normalized]],
    ['out of order rows', [{ ...normalized, id: 'kimi', windows: [{ ...normalizedWindow, pool: 'main' }] }, normalized]],
    ['duplicate candidates', [{ ...normalized, windows: [normalizedWindow, normalizedWindow] }]],
    ['control bytes in a pool', [{ ...normalized, windows: [{ ...normalizedWindow, pool: 'gemini\x07' }] }]],
    ['a forbidden kind', [{ ...normalized, windows: [{ ...normalizedWindow, kind: 'month' }] }]],
    ['the old Cursor main pool', [{ ...normalized, id: 'cursor', windows: [{ ...normalizedWindow, kind: 'week', pool: 'main' }] }]],
    ['a weekly Cursor spend pool', [{ ...normalized, id: 'cursor', windows: [{ ...normalizedWindow, kind: 'week', pool: 'spend' }] }]],
    ['an excessive reset', [{ ...normalized, windows: [{ ...normalizedWindow, resetsAt: (NOW + 6 * HOUR) / 1000 }] }]],
    ['a reset beyond its own sample horizon', [{ ...normalized, windows: [{ ...normalizedWindow,
      sampledAt: NOW - 1000, resetsAt: (NOW + 5 * HOUR + SLACK) / 1000 }] }]],
    ['no window sample time', [{ ...normalized, windows: [{ ...normalizedWindow, sampledAt: undefined }] }]],
    ['a reset at the sample', [{ ...normalized, windows: [{ ...normalizedWindow, resetsAt: NOW / 1000 }] }]],
    ['a reset between milliseconds', [{ ...normalized, windows: [{ ...normalizedWindow, resetsAt: (NOW + 0.5) / 1000 }] }]],
  ])('refetches a usage-null cache entry with %s', async (_name, limits) => {
    await writeCache(dirname(cache), 'tokenmeter-hud', { usage: null, limits }, 30_000, NOW);
    await stub(withProviders([gemini]));
    expect(await gatherReading()).toEqual({ codex: usage, limits: [normalized] });
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it('skips a window already reset at gather and keeps a live one until its exact reset', async () => {
    const expired = { ...mainMonth, window: 'five_hour', at: NOW - HOUR, resets_at: NOW };
    const week = { ...mainMonth, window: 'week', pct: 100, resets_at: NOW + 123 };
    await stub(withProviders([{ ...kimi, windows: [expired, week, mainMonth] }]));
    const liveLine = 'Kimi 7d ████████ 100% (0m) · 1mo ████░░░░ 50% (1h) limited';
    expect(stripAnsi(await renderReading()).split('\n').at(-1)).toBe(liveLine);
    setClock(NOW + 122);
    expect(stripAnsi(await renderReading()).split('\n').at(-1)).toBe(liveLine.replace('(1h)', '(59m)'));
    setClock(NOW + 123);
    expect(stripAnsi(await renderReading()).split('\n').at(-1)).toBe('Kimi 7d reset · 1mo ████░░░░ 50% (59m)');
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it('uses the next cached pool after the highest pool resets without a child run', async () => {
    const code = { ...mainMonth, pool: 'code', pct: 100, resets_at: NOW + 10_000, over: true };
    await stub(withProviders([{ ...kimi, windows: [mainMonth, code] }]));
    expect(stripAnsi(await renderReading()).split('\n').at(-1)).toBe('Kimi 1mo ████████ 100% (0m) limited');
    setClock(NOW + 10_000);
    expect(stripAnsi(await renderReading()).split('\n').at(-1)).toBe('Kimi 1mo ████░░░░ 50% (59m)');
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it('hides both Codex and limits when stdout exceeds the byte cap', async () => {
    await stub(JSON.stringify(withProviders([gemini])) + ' '.repeat(16_384));
    expect(await gatherReading()).toEqual({ codex: null, limits: [] });
    expect(await fs.readFile(cache, 'utf8')).toBe(JSON.stringify({ data: { usage: null }, timestamp: NOW, ttl: 30_000 }));
  });
});
