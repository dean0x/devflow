/**
 * Tests for src/core/model-discovery.ts
 *
 * Test strategy:
 *
 *  T1 (real-binary, skip if not available): discoverExternalModels returns
 *     known:true with a live result when the routing runtime is installed and
 *     accessible. Validates the full happy path including cache write. T1 and T13
 *     run the real runtime through an injected spawn that skips the production
 *     deadline (machine load); the deadline itself is covered by T4 and AC-P8.
 *     A beforeAll in each of the describes that run node under a time bound (T1,
 *     T13, T4, T14, AC-P8) pays the cold node exec once, in setup.
 *
 *  T2 (real-binary): discoverExternalModels with SUBSWITCH_CONFIG pointing at
 *     a legacy config causes exit 1 → known:false (env stripping test: if the
 *     var were NOT stripped this would never be reachable since scrubChildEnv
 *     strips SUBSWITCH_CONFIG; this test verifies that no caller re-injects it).
 *     Implemented via injectable spawnAndCollect to avoid env leakage.
 *
 *  T3: Both catalog commands run from the private model cache folder.
 *
 *  T4 (real binary skip): stub binary with exitCode != 0 falls back to stale
 *     cache when available, not live result. Validates the degradation path.
 *     Uses a real binary (shell script) that exits non-zero
 *     rather than a mock that always pretends to exit 0.
 *
 *  T14 (production spawn, success path): a `.js` stub that prints the payload and
 *     exits 0 — in one write and in several chunks — yields known:true with
 *     source:'live' through the production spawn, with no spawnAndCollect injection.
 *     A direct assertion also pins SPAWN_TIMEOUT_MS at 6 s or more.
 *
 *  T6: External discovery uses ['models', '--json', '--schema-version', '4'].
 *     Injectable dep captures the actual argv and asserts it is exactly right.
 *     Guards against conditional argv that might degenerate to [] (triggering
 *     the routing runtime's default "serve" dispatch).
 *
 *  T12: pruneOldEntries keeps at most 3 entries after a live write.
 *     Uses injectable resolveProxyBin + spawnAndCollect to run without the
 *     runtime installed. Writes 5 entries upfront; after discovery, exactly 3
 *     remain and they are the newest 3 by embedded timestamp.
 *
 *  AC-P8 (SIGTERM/SIGKILL test): a stub binary that ignores SIGTERM past
 *     SIGKILL_GRACE_MS is killed by SIGKILL; discoverExternalModels returns known:false (not
 *     a hang). Uses a real shell binary.
 *
 * Every path that gates on an exit code exercises a REAL
 *   binary that CAN produce that exit code — not a mock that always returns 0.
 *   In T4 and AC-P8 the real binary is a short shell script written to a temp
 *   file, not a vitest mock.
 *
 * CRITICAL: all tests live in tests/ NOT tests/integration/ — vitest.config.ts
 *   excludes tests/integration/** from npm test. A real-binary test placed there
 *   would never execute, leaving the exit-code paths covered only by mocks.
 */

import { describe, it, expect, assert, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { promises as fsAsync } from 'fs';
import * as nodeFs from 'node:fs';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn } from 'child_process';
import {
  parseModelsJson,
  providerOfEntry,
  providerOfName,
  discoverExternalModels,
  getExternalModelsCached,
  SPAWN_TIMEOUT_MS,
  SIGKILL_GRACE_MS,
  type ExternalModelCatalog,
  type ModelDiscoveryDeps,
} from '../src/core/model-discovery.js';
import { PINNED_RELAY_VERSION } from '../src/core/doctor-json.js';
import { modelPayload, modelRow } from './fixtures/model-catalog.js';
import * as discovery from '../src/core/model-discovery.js';
import { buildModelChoices } from '../src/core/model-choices.js';
import { isPaidModelName, ROUTING_PROVIDERS } from '../src/core/routing-providers.js';
import { resolveProxyBin } from '../src/core/proxy-state.js';
import { scrubChildEnv } from '../src/core/proxy-log.js';
import { modelCacheDir, parseRawEnvelope, writeCache } from '../src/core/cache.js';
import { COLD_EXEC_WARM_BOUND_MS, COLD_EXEC_WARM_HOOK_MS } from './helpers/warm-fake-executable.js';

vi.mock('node:fs', { spy: true });

// ---------------------------------------------------------------------------
// Constants mirroring model-discovery.ts internals
// ---------------------------------------------------------------------------

const CACHE_KEY_PREFIX = 'external-models-v2-';
const CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
// SPAWN_TIMEOUT_MS and SIGKILL_GRACE_MS are imported from model-discovery.ts (C2-CPLX-8)

// ---------------------------------------------------------------------------
// Minimal valid payload for parser tests
// ---------------------------------------------------------------------------

const VALID_RESPONSE = modelPayload([
  modelRow('codex', 'sol', { resolvedId: 'gpt-5.6-sol', aliases: [{ name: 'v5sol', source: 'config' }] }),
  modelRow('codex', 'terra', { resolvedId: 'gpt-5.4-terra' }),
]);
const VALID_PAYLOAD = JSON.stringify(VALID_RESPONSE);

// ---------------------------------------------------------------------------
// Setup — isolated temp directories per test
// ---------------------------------------------------------------------------

let tmpDir: string;
let cacheDir: string;
let logPath: string;

/**
 * The discovery log, for an assertion message. A `known: false` in the live-runtime
 * tests (T1, T13) must show why: a non-zero exit from the runtime, a parse failure,
 * or a `[test-harness]` line when the harness bound below was hit.
 */
function discoveryLog(file: string = logPath): string {
  try {
    return fs.readFileSync(file, 'utf-8') || '(empty log)';
  } catch {
    return '(no log)';
  }
}

/**
 * Upper bound for one live-runtime spawn in T1 and T13. It is a harness guard, not a
 * production value. The production deadline (SPAWN_TIMEOUT_MS) is covered with stubs
 * in T4, T14 and AC-P8, so the live-runtime tests must not race it. A real
 * `node <runtime>/dist/cli.js models --json` exec took 1.0-5.4 s on a loaded machine
 * (the range SPAWN_TIMEOUT_MS is sized for); the harness uses a wider margin than that
 * range, so a slow but correct exec still finishes. The bound sits under
 * LIVE_SPAWN_TEST_TIMEOUT_MS, so a hit fails the assertion with a `[test-harness]` log
 * line instead of ending as a bare vitest timeout.
 */
const LIVE_SPAWN_HARNESS_BOUND_MS = 8_000;

/**
 * Test timeout for one live-runtime test (T1, T13): the harness bound plus room for
 * resolving the bin, writing the cache and parsing.
 */
const LIVE_SPAWN_TEST_TIMEOUT_MS = LIVE_SPAWN_HARNESS_BOUND_MS + 2_000;

/** Cap on the child stderr kept for the failure log. */
const LIVE_SPAWN_STDERR_CAP = 4_096;

type SpawnAndCollect = NonNullable<ModelDiscoveryDeps['spawnAndCollect']>;

/**
 * The live-runtime spawn behind spawnLiveRuntime and the warm-up exec. It runs the
 * exact options discoverExternalModels builds (execPath, binPath, argv, env, cwd) as a
 * plain child process and collects stdout and the exit code, with no production
 * deadline. The tests still prove that production builds the right spawn options
 * (including the env isolation T13 checks) and parses the real runtime output.
 *
 * Bounded by `boundMs`: on a hit the child is killed with SIGKILL, a `[test-harness]`
 * line goes to `logFile`, and the result is exitCode -1. Child stderr goes to
 * `logFile` when the exit is non-zero.
 */
const spawnLive = (
  opts: Parameters<SpawnAndCollect>[0],
  boundMs: number,
  logFile: string,
): ReturnType<SpawnAndCollect> =>
  new Promise((resolve) => {
    const note = (line: string): void => {
      try {
        fs.appendFileSync(logFile, `${line}\n`);
      } catch {
        // The log is diagnostic only; the assertion message falls back to '(no log)'.
      }
    };

    const proc = spawn(opts.execPath, [opts.binPath, ...opts.argv], {
      env: opts.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: opts.cwd,
    });

    let settled = false;
    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8');
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < LIVE_SPAWN_STDERR_CAP) stderr += chunk.toString('utf-8');
    });

    const bound = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill('SIGKILL'); } catch { /* already dead */ }
      note(
        `[test-harness] HARNESS FAILURE: live runtime spawn exceeded the ` +
          `${boundMs} ms harness bound (not the production spawn deadline)`,
      );
      resolve({ exitCode: -1, stdout: '', timedOut: false });
    }, boundMs);

    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(bound);
      if (code !== 0 && stderr.length > 0) {
        note(`[test-harness] runtime stderr: ${stderr.slice(0, LIVE_SPAWN_STDERR_CAP)}`);
      }
      resolve({ exitCode: code ?? 1, stdout, timedOut: false });
    });

    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(bound);
      note(`[test-harness] live runtime spawn error: ${err.message}`);
      resolve({ exitCode: -1, stdout: '', timedOut: false });
    });
  });

/** spawnAndCollect for the live-runtime tests (T1, T13): bounded by LIVE_SPAWN_HARNESS_BOUND_MS. */
const spawnLiveRuntime: SpawnAndCollect = (opts) =>
  spawnLive(opts, LIVE_SPAWN_HARNESS_BOUND_MS, logPath);

/** Deps for the live-runtime tests: the real bin resolver, the unraced spawn. */
const liveRuntimeDeps: ModelDiscoveryDeps = { spawnAndCollect: spawnLiveRuntime };

/**
 * One warm-up exec of node with `binPath`, through the same spawn code and with the same
 * execPath, argv, env shape and cwd that discoverExternalModels builds, so the cold exec
 * is paid in a setup hook and not inside a test. On macOS under fork-heavy load (other
 * test files running at once), the first exec of node waits in the syspolicyd queue for
 * seconds, and the next one takes ~30 ms. Without the warm-up, the first test that runs
 * node under a time bound pays that wait inside the bound and can hit it. Linux has no
 * such queue, so there the warm-up costs one fast exec.
 *
 * It writes no cache and reads no user config (XDG_CONFIG_HOME is an empty temp
 * directory, as in production). A warm-up that does not exit 0 within
 * COLD_EXEC_WARM_BOUND_MS fails the hook with the harness log, so the cause shows here and
 * not as a timeout in a test.
 */
async function warmNodeExec(binPath: string, what: string): Promise<void> {
  const warmDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'devflow-model-discovery-warm-'));
  const warmLog = path.join(warmDir, 'proxy.log');
  try {
    const warm = await spawnLive(
      {
        execPath: process.execPath,
        binPath,
        argv: ['models', '--json'],
        env: { ...scrubChildEnv(), NO_COLOR: '1', XDG_CONFIG_HOME: warmDir },
        cwd: warmDir,
      },
      COLD_EXEC_WARM_BOUND_MS,
      warmLog,
    );
    expect(
      warm.exitCode,
      `the ${what} warm-up exec did not exit 0 within ${COLD_EXEC_WARM_BOUND_MS} ms: ${discoveryLog(warmLog)}`,
    ).toBe(0);
  } finally {
    await fsAsync.rm(warmDir, { recursive: true, force: true });
  }
}

/**
 * beforeAll for the describes that run the live runtime (T1, T13): one real
 * `models --json` exec of the installed runtime.
 *
 * When the runtime is absent the tests skip themselves, so there is nothing to warm
 * and this returns.
 */
async function warmLiveRuntime(): Promise<void> {
  const binResult = await resolveProxyBin();
  if (!binResult.ok) {
    if (binResult.error.includes('MODULE_NOT_FOUND') || binResult.error.includes('routing runtime')) {
      return;
    }
    throw new Error(`resolveProxyBin failed unexpectedly: ${binResult.error}`);
  }
  await warmNodeExec(binResult.value.binPath, 'live runtime');
}

/**
 * beforeAll for T4, whose per-test `.js` stubs (the overflow and spawn-failure cases) run
 * through the production spawn: the same warm-up exec as warmLiveRuntime, with a throwaway
 * stub that exits 0, so the cold exec of node is paid here. It warms node, not a stub
 * file. A describe whose assertions need the exact stub file to be warm writes it once and
 * warms it by path instead (T14 and useSigtermIgnoringStub).
 */
async function warmNodeStub(): Promise<void> {
  const stubDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'devflow-model-discovery-stub-warm-'));
  try {
    const stub = path.join(stubDir, 'warm-stub.js');
    await fsAsync.writeFile(stub, '// warm-up stub: exits 0\n');
    await warmNodeExec(stub, 'node stub');
  } finally {
    await fsAsync.rm(stubDir, { recursive: true, force: true });
  }
}

/**
 * A SIGTERM-ignoring node stub that is written once per describe and warmed in
 * `beforeAll` as that exact file, so the run under the production deadline is not the
 * first run of a newly written stub (T4 and AC-P8 assert on a PID the stub writes
 * inside that deadline). While the `warming` marker exists next to it the stub exits 0,
 * so the warm-up returns; without the marker it writes `stub.pid`, ignores SIGTERM and
 * hangs. Call it once per describe while the file is collected; read the stub from the
 * returned function inside a test, which also clears any earlier PID file.
 */
function useSigtermIgnoringStub(): () => { stub: string; pidFile: string } {
  let stubDir = '';

  beforeAll(async () => {
    stubDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'devflow-model-discovery-sigterm-stub-'));
    const marker = path.join(stubDir, 'warming');
    const stubContent = [
      '// SIGTERM-ignoring stub: warm-up run exits 0, a timed run ignores SIGTERM and hangs',
      `const fs = require('fs');`,
      `const path = require('path');`,
      `if (fs.existsSync(path.join(__dirname, 'warming'))) process.exit(0);`,
      `fs.writeFileSync(path.join(__dirname, 'stub.pid'), String(process.pid));`,
      `process.on('SIGTERM', () => {});  // ignore SIGTERM — must be SIGKILL'd`,
      `setInterval(() => {}, 100000);    // hold event loop open indefinitely`,
    ].join('\n') + '\n';
    await fsAsync.writeFile(path.join(stubDir, 'stub.js'), stubContent);
    await fsAsync.writeFile(marker, '');
    await warmNodeExec(path.join(stubDir, 'stub.js'), 'SIGTERM-ignoring stub');
    await fsAsync.rm(marker, { force: true });
  }, COLD_EXEC_WARM_HOOK_MS);

  afterAll(async () => {
    await fsAsync.rm(stubDir, { recursive: true, force: true });
  });

  return () => {
    const pidFile = path.join(stubDir, 'stub.pid');
    fs.rmSync(pidFile, { force: true });
    return { stub: path.join(stubDir, 'stub.js'), pidFile };
  };
}

beforeEach(async () => {
  tmpDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'devflow-model-discovery-'));
  cacheDir = modelCacheDir(tmpDir);
  logPath = path.join(tmpDir, 'proxy.log');
  await fsAsync.mkdir(cacheDir, { recursive: true, mode: 0o700 });
});

afterEach(async () => {
  await fsAsync.rm(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// parseModelsJson — pure function tests (no I/O)
// ---------------------------------------------------------------------------

it('keeps the native bare line and the other provider’s routed line for a shared family', () => {
  const result = parseModelsJson(JSON.stringify({
    kind: 'models', schemaVersion: 4, client: 'claude-code', subswitchVersion: '0.15.0',
    families: [
      { provider: 'codex', family: 'astra', bareName: 'astra', routedName: 'codex:astra', modelLine: 'astra',
        resolvedId: 'gpt-astra', routable: true, retired: false, picker: true },
      { provider: 'cursor', family: 'astra', bareName: null, routedName: 'cursor:astra', modelLine: 'cursor:astra',
        resolvedId: 'gpt-astra', routable: true, retired: false, picker: true },
    ],
  }));
  expect(result).toMatchObject({ ok: true, value: { rows: [{ modelLine: 'astra' }, { modelLine: 'cursor:astra' }] } });
});

describe('schema 4 catalog', () => {
  it.each([{ schemaVersion: 1 }, { schemaVersion: '4' }, { kind: 'doctor' }, { client: 'codex' }, { families: {} }])(
    'rejects a mismatched envelope: %j', patch => {
      expect(parseModelsJson(JSON.stringify({ ...VALID_RESPONSE, ...patch })).ok).toBe(false);
    },
  );

  it('does not index a user alias or treat a version ID as a model line', () => {
    const result = parseModelsJson(VALID_PAYLOAD);
    expect(result).toMatchObject({ ok: true, value: { rows: [{ modelLine: 'sol' }, { modelLine: 'terra' }], droppedRows: 0 } });
  });

  it('drops all rows with the same bare line, with no winner', () => {
    const result = parseModelsJson(JSON.stringify(modelPayload([
      modelRow('codex', 'astra'), modelRow('cursor', 'astra'), modelRow('kimi', 'astra'), modelRow('gemini', 'carbon'),
    ])));
    expect(result).toMatchObject({ ok: true, value: {
      bareLines: new Map([['carbon', expect.objectContaining({ provider: 'gemini' })]]), droppedRows: 3,
    } });
  });

  it('drops a bare claim that collides with another provider’s resolved ID', () => {
    const result = parseModelsJson(JSON.stringify(modelPayload([
      modelRow('cursor', 'custom-id'),
      modelRow('codex', 'sol', { resolvedId: 'custom-id' }),
    ])));
    expect(result).toMatchObject({ ok: true, value: { rows: [{ modelLine: 'sol' }], droppedRows: 1 } });
  });

  it('keeps a bare line when a provider that needs its qualifier has the same ID', () => {
    const result = parseModelsJson(JSON.stringify(modelPayload([
      modelRow('gemini', 'gemini-4-hydrogen-high'),
      modelRow('agy', 'gemini-4-hydrogen-high', { bareName: null, modelLine: 'agy:gemini-4-hydrogen-high' }),
    ])));
    assert(result.ok);
    expect(result.value.droppedRows).toBe(0);
    expect(result.value.bareLines.get('gemini-4-hydrogen-high')?.provider).toBe('gemini');
  });

  it('drops conflicting provider-local family choices instead of picking a winner', () => {
    const result = parseModelsJson(JSON.stringify(modelPayload([
      modelRow('codex', 'sol'), modelRow('codex', 'sol', { bareName: null, modelLine: 'codex:sol' }),
      modelRow('cursor', 'grok'),
    ])));
    expect(result).toMatchObject({ ok: true, value: { rows: [{ modelLine: 'grok' }], droppedRows: 2 } });
  });

  it.each([
    { modelLine: undefined }, { modelLine: null }, { modelLine: 'cursor:sol' }, { modelLine: 'codex:wrong' },
    { bareName: 'other' }, { bareName: 'x'.repeat(65) }, { resolvedId: 'bad\u001b[2J' },
    { provider: 'together' }, { modelLine: 'sol\n' }, { picker: 'true' },
  ])('drops and counts a malformed row: %j', patch => {
    const result = parseModelsJson(JSON.stringify(modelPayload([modelRow('codex', 'sol', patch), modelRow('cursor', 'grok')])));
    expect(result).toMatchObject({ ok: true, value: { rows: [{ modelLine: 'grok' }], droppedRows: 1 } });
  });

  it.each(['inherit', 'default', 'best', 'claude-opus-test'])('drops reserved routed name %s', name => {
    const row = modelRow('cursor', name, { bareName: null, modelLine: `cursor:${name}` });
    expect(parseModelsJson(JSON.stringify(modelPayload([row]))).ok).toBe(false);
  });

  it.each(['haiku', 'sonnet', 'opus', 'fable'])('admits routed Cursor %s but rejects its bare and other provider forms', name => {
    const result = parseModelsJson(JSON.stringify(modelPayload([
      modelRow('cursor', name, { bareName: null, modelLine: `cursor:${name}` }), modelRow('cursor', name),
      modelRow('codex', name, { bareName: null, modelLine: `codex:${name}` }),
    ])));
    expect(result).toMatchObject({ ok: true, value: { rows: [{ modelLine: `cursor:${name}` }], droppedRows: 2 } });
  });

  it('proves bare pairs for non-picker, retired and unroutable rows without offering their families', () => {
    const result = parseModelsJson(JSON.stringify(modelPayload([
      modelRow('kimi', 'k3', { family: null, picker: false }),
      modelRow('kimi', 'retired', { retired: true }), modelRow('kimi', 'blocked', { routable: false }),
      modelRow('kimi', 'kimi', { billing: 'unknown', efforts: ['low', 'bogus', 'max'], contextWindow: -1 }),
    ])));
    if (!result.ok) assert.fail(result.error);
    expect([...result.value.families.get('kimi') ?? []]).toEqual([['kimi', expect.objectContaining({
      modelLine: 'kimi', contextWindow: null, billing: 'subscription', efforts: ['low', 'max'],
    })]]);
    const catalog = { known: true, source: 'cache', ...result.value } as const;
    expect(['k3', 'retired', 'blocked'].map(model => providerOfEntry(catalog, { model, provider: 'kimi' }, PINNED_RELAY_VERSION)))
      .toEqual([
        { kind: 'agreed', provider: 'kimi' },
        { kind: 'agreed', provider: 'kimi' },
        { kind: 'agreed', provider: 'kimi' },
      ]);
    expect(result.value.bareLines.get('k3')).toMatchObject({ family: null, resolvedId: 'k3' });
  });

  it('ignores payload qualifiers, enablement, aliases, pins and verification', () => {
    const row = modelRow('cursor', 'grok', { billing: 'paid-only', contextWindow: 100 });
    const base = parseModelsJson(JSON.stringify(modelPayload([row])));
    const result = parseModelsJson(JSON.stringify({ ...modelPayload([{
      ...row, verified: false, aliases: [{ name: 'user-alias' }],
    }]), providers: [{ id: 'cursor', qualifier: 'fake:', enabled: false, allowPaidModels: true }], pins: { grok: 'other' } }));
    if (!base.ok || !result.ok) assert.fail('Both catalogs must parse');
    const choices = buildModelChoices({ known: true, source: 'cache', ...result.value });
    const baseline = buildModelChoices({ known: true, source: 'cache', ...base.value });
    expect(choices.map(choice => choice.modelLine)).toEqual(['grok']);
    expect(choices).toEqual(baseline);
    expect([isPaidModelName(choices, 'grok'), isPaidModelName(baseline, 'grok')]).toEqual([true, true]);
    expect([...result.value.bareLines]).toEqual([...base.value.bareLines]);
    expect([...result.value.families]).toEqual([...base.value.families]);
  });

  it('rejects a catalog with 1,025 rows even if one row is valid', () => {
    const rows = [...Array<null>(1_024).fill(null), modelRow('codex', 'sol')];
    expect(parseModelsJson(JSON.stringify(modelPayload(rows))))
      .toEqual({ ok: false, error: 'unexpected model catalog' });
  });

  it('accepts a catalog with 1,024 rows and drops the 1,023 invalid rows', () => {
    const rows = [...Array<null>(1_023).fill(null), modelRow('codex', 'sol')];
    expect(parseModelsJson(JSON.stringify(modelPayload(rows))))
      .toMatchObject({ ok: true, value: { rows: [{ modelLine: 'sol' }], droppedRows: 1_023 } });
  });

  it('rejects a catalog over the byte limit', () => {
    expect(parseModelsJson(`${VALID_PAYLOAD}${' '.repeat(262_144)}`))
      .toEqual({ ok: false, error: 'catalog is too large' });
  });

  it('resolves a qualifier first, then a bare line, then a unique provider-local name', () => {
    const parsed = parseModelsJson(JSON.stringify(modelPayload([
      modelRow('codex', 'astra', { resolvedId: 'gpt-astra' }),
      modelRow('cursor', 'astra', { resolvedId: 'gpt-astra', bareName: null, modelLine: 'cursor:astra' }),
      modelRow('kimi', 'local', { bareName: null, modelLine: 'kimi:local' }),
    ])));
    if (!parsed.ok) assert.fail(parsed.error);
    const catalog = { known: true, source: 'cache', ...parsed.value } as const;
    expect(['cursor:astra', 'astra', 'local', 'opus', 'other:astra'].map(name => providerOfName(catalog, name)))
      .toEqual(['cursor', 'codex', 'kimi', null, null]);
  });
});

describe('parseModelsJson — branding constraint (AC-F9)', () => {
  it('error messages do not contain the routing runtime package name', () => {
    const result = parseModelsJson('not json');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // 'subswitch' must never appear in user-visible error text
    expect(result.error.toLowerCase()).not.toContain('subswitch');
  });
});

// ---------------------------------------------------------------------------
// getExternalModelsCached — sync, no spawn
// ---------------------------------------------------------------------------

describe('getExternalModelsCached', () => {
  it('returns known:false when cacheDir does not exist', () => {
    const missing = path.join(tmpDir, 'no-such-dir');
    const result = getExternalModelsCached(missing);
    expect(result.known).toBe(false);
  });

  it('returns known:false when cacheDir is empty', () => {
    const result = getExternalModelsCached(cacheDir);
    expect(result.known).toBe(false);
  });

  it('returns the cached catalog when a valid entry exists', async () => {
    await writeCache(cacheDir, `${CACHE_KEY_PREFIX}0.2.0`, VALID_PAYLOAD, CACHE_TTL_MS);
    const result = getExternalModelsCached(cacheDir);
    expect(result.known).toBe(true);
    if (!result.known) return;
    expect(result.rows.length).toBe(2);
    // Fresh entry with full 24h TTL must yield 'cache', not 'stale-cache'.
    // Deleting the cache read path would make this fail.
    expect(result.source).toBe('cache');
  });

  it('accepts a valid catalog with an encoded envelope larger than 64 KiB', async () => {
    const raw = JSON.stringify({ ...VALID_RESPONSE, danglingAliases: '"'.repeat(129_000) });
    const key = `${CACHE_KEY_PREFIX}${PINNED_RELAY_VERSION}`;
    await writeCache(cacheDir, key, raw, CACHE_TTL_MS);
    expect(getExternalModelsCached(cacheDir)).toMatchObject({ known: true, rows: [{ modelLine: 'sol' }, { modelLine: 'terra' }] });
  });

  it('ignores v1 entries and prunes only retired cache files after a live v2 write', async () => {
    const keep = ['external-models-v2-0.14.0.json', 'unrelated.json', 'external-models-v1-linked.json'];
    const unrelated = path.join(cacheDir, 'unrelated.json');
    await writeCache(cacheDir, 'external-models-v1-0.15.0', VALID_PAYLOAD, CACHE_TTL_MS);
    await fsAsync.writeFile(path.join(cacheDir, 'external-models-v1-0.14.0.json.tmp.interrupted'), 'partial');
    await fsAsync.writeFile(unrelated, 'keep');
    await fsAsync.symlink(unrelated, path.join(cacheDir, 'external-models-v1-linked.json'));
    expect(getExternalModelsCached(cacheDir)).toEqual({ known: false });
    await writeCache(cacheDir, 'external-models-v2-0.14.0', VALID_PAYLOAD, CACHE_TTL_MS);

    const spawnAndCollect = vi.fn(async () => ({ exitCode: 0, stdout: VALID_PAYLOAD, timedOut: false }));
    expect(await discoverExternalModels(cacheDir, logPath, {
      resolveProxyBin: async () => ({ ok: true, value: { binPath: '/fixture', version: PINNED_RELAY_VERSION, npxWarning: false } }),
      spawnAndCollect,
    })).toMatchObject({ known: true, source: 'live' });
    expect(spawnAndCollect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      argv: ['models', '--json', '--schema-version', '4'],
    }));
    expect(getExternalModelsCached(cacheDir, PINNED_RELAY_VERSION)).toMatchObject({ known: true, source: 'cache' });
    expect((await fsAsync.readdir(cacheDir)).sort()).toEqual([...keep, `external-models-v2-${PINNED_RELAY_VERSION}.json`].sort());
    await expect(fsAsync.readFile(unrelated, 'utf8')).resolves.toBe('keep');
  });

  it('returns source:stale-cache for an expired entry', async () => {
    // Wait for expiry. The cache reader can still use an expired entry.
    await writeCache(cacheDir, `${CACHE_KEY_PREFIX}0.1.0`, VALID_PAYLOAD, 1);
    await new Promise((r) => setTimeout(r, 10));
    const result = getExternalModelsCached(cacheDir);
    expect(result.known).toBe(true);
    if (!result.known) return;
    expect(result.source).toBe('stale-cache');
  });

  it('picks the newest entry by embedded timestamp across multiple versions', async () => {
    // Write two entries; the one for version 0.2.0 has the higher timestamp
    const olderPayload = JSON.stringify(modelPayload([modelRow('codex', 'gpt-older')]));
    await writeCache(cacheDir, `${CACHE_KEY_PREFIX}0.1.0`, olderPayload, CACHE_TTL_MS);
    await new Promise((r) => setTimeout(r, 5)); // ensure different timestamps
    await writeCache(cacheDir, `${CACHE_KEY_PREFIX}0.2.0`, VALID_PAYLOAD, CACHE_TTL_MS);

    const result = getExternalModelsCached(cacheDir);
    expect(result.known).toBe(true);
    if (!result.known) return;
    // Should return the newer entry's models (gpt-5.6-sol, gpt-5.4-terra)
    const ids = result.rows.map(row => row.resolvedId);
    expect(ids).toContain('gpt-5.6-sol');
    expect(ids).not.toContain('gpt-older');
  });

  it('proves bare ownership only for the current relay, even if another fresh cache entry is newer', async () => {
    const pair = { model: 'carbon', provider: 'kimi' };
    const current = modelPayload([modelRow('kimi', 'carbon')]);
    const newer = { ...modelPayload([modelRow('cursor', 'carbon')]), subswitchVersion: '0.19.0' };
    await writeCache(cacheDir, `${CACHE_KEY_PREFIX}${PINNED_RELAY_VERSION}`, JSON.stringify(current), CACHE_TTL_MS, Date.now() - 1000);
    await writeCache(cacheDir, `${CACHE_KEY_PREFIX}0.19.0`, JSON.stringify(newer), CACHE_TTL_MS);
    const exact = getExternalModelsCached(cacheDir, PINNED_RELAY_VERSION, { displayFallback: true });
    const display = getExternalModelsCached(cacheDir, '0.20.0', { displayFallback: true });
    expect(providerOfEntry(exact, pair, PINNED_RELAY_VERSION)).toEqual({ kind: 'agreed', provider: 'kimi' });
    expect(providerOfEntry(display, pair, '0.19.0')).toEqual({ kind: 'mismatch' });
    expect(providerOfEntry(display, pair, '0.20.0')).toEqual({ kind: 'unproven' });
  });

  it('returns known:false when the only entry has a corrupt payload', async () => {
    // Manually write a cache file with corrupt JSON as the data field
    const corruptPayload = JSON.stringify({
      data: 'not-valid-models-json{{{',
      timestamp: Date.now(),
      ttl: CACHE_TTL_MS,
    });
    await fsAsync.writeFile(
      path.join(cacheDir, `${CACHE_KEY_PREFIX}corrupt.json`),
      corruptPayload,
      'utf-8',
    );
    const result = getExternalModelsCached(cacheDir);
    expect(result.known).toBe(false);
  });

  it('uses the older valid catalog when the newest entry has a corrupt payload', async () => {
    const timestamp = Date.now() - CACHE_TTL_MS;
    await writeCache(cacheDir, `${CACHE_KEY_PREFIX}0.1.0`, VALID_PAYLOAD, 1, timestamp);
    await writeCache(cacheDir, `${CACHE_KEY_PREFIX}0.2.0`, '{', 1, timestamp + 1);

    const result = getExternalModelsCached(cacheDir);
    expect(result.known && [result.source, result.rows.map(row => row.resolvedId)]).toEqual([
      'stale-cache', ['gpt-5.6-sol', 'gpt-5.4-terra'],
    ]);
  });
});

// ---------------------------------------------------------------------------
// discoverExternalModels — injectable dep tests (no real process spawn)
// ---------------------------------------------------------------------------

describe('Claude model discovery', () => {
  const ids = ['claude-opus-4-7', 'claude-fable-5', 'claude-sonnet-4-6', 'claude-haiku-4-5'];
  const envelope = { kind: 'models', schemaVersion: 3, client: 'claude-code', models: { codex: ['gpt-test'], claude: ids } };
  const payload = JSON.stringify(envelope);
  const version = '0.14.0';
  const resolveProxyBin: ModelDiscoveryDeps['resolveProxyBin'] = async () => ({
    ok: true, value: { binPath: '/fake/bin', npxWarning: false, version },
  });

  const parseIds = (claude: readonly unknown[]) =>
    discovery.parseClaudeModelsJson(JSON.stringify({ ...envelope, models: { ...envelope.models, claude } }));

  it('reads valid Claude ids and gives each shipped family its model', () => {
    expect(parseIds([null, { id: 'claude-row' }, 'not-claude', 'claude-\ninvalid', ...ids])).toEqual({ ok: true, value: {
      ids: new Set(ids),
      aliasToId: new Map([
        ['opus', 'claude-opus-4-7'], ['fable', 'claude-fable-5'], ['sonnet', 'claude-sonnet-4-6'], ['haiku', 'claude-haiku-4-5'],
      ]),
    } });
  });

  it.each([
    ['a missing part is lower', ['claude-opus-5', 'claude-opus-5-5'], 'claude-opus-5-5'],
    ['a zero part is higher than a missing part', ['claude-opus-5', 'claude-opus-5-0'], 'claude-opus-5-0'],
    ['parts compare as numbers', ['claude-opus-5-9', 'claude-opus-5-10'], 'claude-opus-5-10'],
    ['the first part decides', ['claude-opus-4-9', 'claude-opus-5'], 'claude-opus-5'],
    ['a date is not a version part', ['claude-opus-4-20250514', 'claude-opus-4-6'], 'claude-opus-4-6'],
    ['a dated id keeps its version', ['claude-opus-5', 'claude-opus-5-5-20261101'], 'claude-opus-5-5-20261101'],
    ['an id with other text is not a version', ['claude-opus-5-preview', 'claude-opus-4-6'], 'claude-opus-4-6'],
  ])('selects the highest family version in each list order: %s', (_name, claude, highest) => {
    for (const list of [claude, [...claude].reverse()]) {
      expect(parseIds(list)).toEqual({ ok: true, value: { ids: new Set(claude), aliasToId: new Map([['opus', highest]]) } });
    }
  });

  it('keeps an id of an unknown family without an alias', () => {
    expect(parseIds(['claude-other-9'])).toEqual({ ok: true, value: { ids: new Set(['claude-other-9']), aliasToId: new Map() } });
  });

  it.each(['{', 'null', ...[
    { schemaVersion: 2 }, { schemaVersion: '3' }, { kind: 'doctor' }, { client: 'codex' }, { models: null }, { models: ids },
    { models: { codex: ids } }, { models: { claude: 'claude-opus-4-7' } }, { models: { claude: [null] } },
  ].map(change => JSON.stringify({ ...envelope, ...change }))])('returns an error for an invalid catalog: %s', raw => {
    expect(discovery.parseClaudeModelsJson(raw)).toMatchObject({ ok: false });
  });

  function mockFolderOwner(dir: string, lstat: typeof nodeFs.lstatSync) {
    return vi.mocked(nodeFs.lstatSync).mockImplementation((target, options) => {
      const entry = lstat(target, options);
      if (target === dir && entry !== undefined) {
        return Object.assign(entry, { uid: typeof entry.uid === 'bigint' ? entry.uid + 1n : entry.uid + 1 });
      }
      return entry;
    });
  }

  const catalogs = [
    { name: 'Claude', discover: discovery.discoverClaudeModels, cached: discovery.getClaudeModelsCached,
      prefix: 'claude-models-v2-', raw: payload },
    { name: 'external', discover: discoverExternalModels, cached: getExternalModelsCached,
      prefix: CACHE_KEY_PREFIX, raw: VALID_PAYLOAD },
  ];

  describe.each(catalogs)('$name catalog folders', ({ discover, cached, prefix, raw }) => {
    it.each(['models', 'cache'])('does not read or spawn through a linked %s folder (TP-43)', async name => {
      const dir = name === 'models' ? cacheDir : path.dirname(cacheDir);
      await writeCache(cacheDir, `${prefix}${version}`, raw, CACHE_TTL_MS);
      expect(cached(cacheDir, version)).toMatchObject({ known: true, source: 'cache' });
      const moved = path.join(tmpDir, 'moved');
      await fsAsync.rename(dir, moved);
      await fsAsync.chmod(moved, 0o755);
      await fsAsync.symlink(moved, dir, 'dir');
      const spawnAndCollect = vi.fn(async () => ({ exitCode: 0, stdout: raw, timedOut: false }));

      expect(await discover(cacheDir, logPath, { resolveProxyBin, spawnAndCollect })).toEqual({ known: false });
      expect(spawnAndCollect).not.toHaveBeenCalled();
      expect((await fsAsync.stat(moved)).mode & 0o7777).toBe(0o755);
      const expected = `[model-discovery] Cannot use ${name} folder: it is a symbolic link.\n`;
      expect(discoveryLog()).toBe(expected);
      expect(cached(cacheDir, version)).toEqual({ known: false });
      const statusLog = path.join(tmpDir, 'logs', 'proxy.log');
      await vi.waitFor(() => expect(discoveryLog(statusLog)).toBe(expected));
    });

    describe.each(['models', 'cache'])('%s folder (TP-43)', name => {
      afterEach(() => { vi.mocked(nodeFs.lstatSync).mockReset(); });

      it.each(['link', 'different owner'])('does not prune a warm catalog if the folder changes to a %s after the live write (TP-43)', async change => {
        const dir = name === 'models' ? cacheDir : path.dirname(cacheDir);
        const moved = path.join(tmpDir, 'moved');
        const savedDir = change === 'link' ? path.join(moved, path.relative(dir, cacheDir)) : cacheDir;
        const older = ['0.1.0', '0.2.0', '0.3.0'];
        for (const cachedVersion of older) await writeCache(cacheDir, `${prefix}${cachedVersion}`, raw, CACHE_TTL_MS);
        expect(cached(cacheDir, older[0])).toMatchObject({ known: true, source: 'cache' });
        const { lstatSync } = await vi.importActual<typeof nodeFs>('node:fs');
        const rename = fsAsync.rename;
        const write = vi.spyOn(fsAsync, 'rename').mockImplementationOnce(async (from, to) => {
          await rename(from, to);
          if (change === 'link') {
            await rename(dir, moved);
            await fsAsync.symlink(moved, dir, 'dir');
          } else mockFolderOwner(dir, lstatSync);
        });
        const spawnAndCollect = vi.fn(async () => ({ exitCode: 0, stdout: raw, timedOut: false }));
        const discoverNow = () => discover(cacheDir, logPath, { resolveProxyBin, spawnAndCollect });
        try {
          expect(await discoverNow()).toMatchObject({ known: true, source: 'live' });
          const reason = change === 'link' ? 'it is a symbolic link' : 'it belongs to a different user';
          expect(discoveryLog()).toBe(`[model-discovery] Cannot use ${name} folder: ${reason}.\n`);
          expect((await fsAsync.readdir(savedDir)).sort()).toEqual([...older, version].map(key => `${prefix}${key}.json`).sort());
          expect(await discoverNow()).toEqual({ known: false });
          expect(cached(cacheDir)).toEqual({ known: false });
          expect(spawnAndCollect).toHaveBeenCalledOnce();
        } finally {
          write.mockRestore();
        }
      });

      it.each([0o755, 0o2700])('repairs mode %i before live discovery', async mode => {
        const dir = name === 'models' ? cacheDir : path.dirname(cacheDir);
        await fsAsync.chmod(dir, mode);
        expect((await fsAsync.stat(dir)).mode & 0o7777).toBe(mode);
        const modeAtSpawn = vi.fn(() => fs.statSync(dir).mode & 0o7777);
        const spawnAndCollect = async () => {
          modeAtSpawn();
          return { exitCode: 0, stdout: raw, timedOut: false };
        };

        expect(await discover(cacheDir, logPath, { resolveProxyBin, spawnAndCollect }))
          .toMatchObject({ known: true, source: 'live' });
        expect(modeAtSpawn.mock.results).toEqual([{ type: 'return', value: 0o700 }]);
      });

      it('repairs mode 0755 before reading a cached catalog', async () => {
        const dir = name === 'models' ? cacheDir : path.dirname(cacheDir);
        await writeCache(cacheDir, `${prefix}${version}`, raw, CACHE_TTL_MS);
        await fsAsync.chmod(dir, 0o755);

        expect(cached(cacheDir, version)).toMatchObject({ known: true, source: 'cache' });
        expect((await fsAsync.stat(dir)).mode & 0o7777).toBe(0o700);
      });

      it('refuses a folder with a different owner and logs the reason', async () => {
        const dir = name === 'models' ? cacheDir : path.dirname(cacheDir);
        await writeCache(cacheDir, `${prefix}${version}`, raw, CACHE_TTL_MS);
        const spawnAndCollect = vi.fn(async () => ({ exitCode: 0, stdout: raw, timedOut: false }));
        expect(cached(cacheDir, version)).toMatchObject({ known: true, source: 'cache' });
        const { lstatSync } = await vi.importActual<typeof nodeFs>('node:fs');
        mockFolderOwner(dir, lstatSync);

        expect(await discover(cacheDir, logPath, { resolveProxyBin, spawnAndCollect })).toEqual({ known: false });
        expect(spawnAndCollect).not.toHaveBeenCalled();
        const expected = `[model-discovery] Cannot use ${name} folder: it belongs to a different user.\n`;
        expect(discoveryLog()).toBe(expected);
        expect(cached(cacheDir, version)).toEqual({ known: false });
        const statusLog = path.join(tmpDir, 'logs', 'proxy.log');
        await vi.waitFor(() => expect(discoveryLog(statusLog)).toBe(expected));
      });
    });

    it('refuses a folder if its mode remains wider after repair', async () => {
      await fsAsync.chmod(cacheDir, 0o755);
      const repair = vi.mocked(nodeFs.fchmodSync).mockImplementationOnce(() => undefined);
      const spawnAndCollect = vi.fn(async () => ({ exitCode: 0, stdout: raw, timedOut: false }));
      try {
        expect(await discover(cacheDir, logPath, { resolveProxyBin, spawnAndCollect })).toEqual({ known: false });
        expect(spawnAndCollect).not.toHaveBeenCalled();
        expect(discoveryLog()).toBe('[model-discovery] Cannot use models folder: its mode must be 0700.\n');
      } finally {
        repair.mockReset();
      }
    });

    it('repairs the parent after the catalog command before it serves a stale entry', async () => {
      const dir = path.dirname(cacheDir);
      await writeCache(cacheDir, `${prefix}${version}`, raw, CACHE_TTL_MS, Date.now() - CACHE_TTL_MS);
      expect(cached(cacheDir)).toMatchObject({ known: true, source: 'stale-cache' });
      const spawnAndCollect = vi.fn(async () => {
        await fsAsync.chmod(dir, 0o755);
        return { exitCode: 1, stdout: '', timedOut: false };
      });

      expect(await discover(cacheDir, logPath, { resolveProxyBin, spawnAndCollect }))
        .toMatchObject({ known: true, source: 'stale-cache' });
      expect(spawnAndCollect).toHaveBeenCalledOnce();
      expect((await fsAsync.stat(dir)).mode & 0o7777).toBe(0o700);
    });

    it('rejects a live result if the models folder became a link during the catalog command', async () => {
      const moved = path.join(tmpDir, 'moved');
      const spawnAndCollect = async () => {
        await fsAsync.rename(cacheDir, moved);
        await fsAsync.symlink(moved, cacheDir, 'dir');
        return { exitCode: 0, stdout: raw, timedOut: false };
      };

      expect(await discover(cacheDir, logPath, { resolveProxyBin, spawnAndCollect })).toEqual({ known: false });
      expect(await fsAsync.readdir(moved)).toEqual([]);
      expect(discoveryLog()).toBe('[model-discovery] Cannot use models folder: it is a symbolic link.\n');
    });

    it('creates missing folders only for live discovery', async () => {
      const root = await fsAsync.mkdtemp(path.join(tmpDir, 'fresh-'));
      const absent = modelCacheDir(root);
      expect(cached(absent)).toEqual({ known: false });
      expect(await fsAsync.readdir(root)).toEqual([]);
      const modeAtSpawn = vi.fn(async (dir: string) => (await fsAsync.stat(dir)).mode & 0o777);
      const spawnAndCollect: NonNullable<ModelDiscoveryDeps['spawnAndCollect']> = async ({ cwd }) => {
        await modeAtSpawn(cwd);
        return { exitCode: 0, stdout: raw, timedOut: false };
      };

      expect(await discover(absent, logPath, { resolveProxyBin, spawnAndCollect })).toMatchObject({ known: true, source: 'live' });
      expect(modeAtSpawn).toHaveBeenCalledExactlyOnceWith(absent);
      expect(await modeAtSpawn.mock.results[0]?.value).toBe(0o700);
      expect((await fsAsync.stat(path.dirname(absent))).mode & 0o777).toBe(0o700);
    });
  });

  it('uses isolated Claude catalog discovery and caches by relay version', async () => {
    const calls: Parameters<NonNullable<ModelDiscoveryDeps['spawnAndCollect']>>[0][] = [];
    const deps: ModelDiscoveryDeps = {
      resolveProxyBin,
      spawnAndCollect: async opts => {
        calls.push(opts);
        return { exitCode: 0, stdout: payload, timedOut: false };
      },
    };
    expect(discovery.getClaudeModelsCached(cacheDir)).toEqual({ known: false });
    expect(await discovery.discoverClaudeModels(cacheDir, logPath, deps)).toMatchObject({ known: true });
    expect(await discovery.discoverClaudeModels(cacheDir, logPath, deps)).toMatchObject({ known: true });
    expect(calls).toEqual([expect.objectContaining({ argv: ['models', '--json', '--schema-version', '3', '--client', 'claude-code'], cwd: cacheDir })]);
    expect(calls[0]?.env).toMatchObject({ XDG_CONFIG_HOME: cacheDir });
    expect(calls[0]?.env).not.toHaveProperty('SUBSWITCH_CONFIG');
    expect(await fsAsync.readdir(cacheDir)).toEqual([`claude-models-v2-${version}.json`]);
    expect(discovery.getClaudeModelsCached(cacheDir, version)).toMatchObject({ known: true });
    expect(discovery.getClaudeModelsCached(cacheDir, '0.12.0')).toEqual({ known: false });
    expect(getExternalModelsCached(cacheDir)).toEqual({ known: false });
  });

  it('ignores entries of the older form and prunes only those after a live write', async () => {
    const linked = 'claude-models-v1-linked.json';
    const unrelated = path.join(cacheDir, 'unrelated.json');
    await writeCache(cacheDir, `claude-models-v1-${version}`, payload, CACHE_TTL_MS);
    await fsAsync.writeFile(unrelated, 'keep');
    await fsAsync.symlink(unrelated, path.join(cacheDir, linked));
    expect(discovery.getClaudeModelsCached(cacheDir, version)).toEqual({ known: false });

    expect(await discovery.discoverClaudeModels(cacheDir, logPath, {
      resolveProxyBin, spawnAndCollect: async () => ({ exitCode: 0, stdout: payload, timedOut: false }),
    })).toMatchObject({ known: true, source: 'live' });
    expect((await fsAsync.readdir(cacheDir)).sort()).toEqual([linked, `claude-models-v2-${version}.json`, 'unrelated.json'].sort());
    await expect(fsAsync.readFile(unrelated, 'utf8')).resolves.toBe('keep');
  });

  it('degrades to unknown after a failed live discovery for a different version', async () => {
    await writeCache(cacheDir, 'claude-models-v2-0.12.0', payload, CACHE_TTL_MS);
    const result = await discovery.discoverClaudeModels(cacheDir, logPath, {
      resolveProxyBin, spawnAndCollect: async () => ({ exitCode: 2, stdout: payload, timedOut: false }),
    });
    expect(result).toEqual({ known: false });
  });

  it.each([
    {
      catalog: 'Claude', discover: discovery.discoverClaudeModels, live: payload,
      prefix: 'claude-models-v2-', otherPrefix: CACHE_KEY_PREFIX, other: VALID_PAYLOAD,
    },
    {
      catalog: 'external', discover: discoverExternalModels, live: VALID_PAYLOAD,
      prefix: CACHE_KEY_PREFIX, otherPrefix: 'claude-models-v2-', other: payload,
    },
  ])('prunes only the $catalog catalog after a live write', async ({ discover, live, prefix, otherPrefix, other }) => {
    const timestamp = Date.now() - 10;
    const versions = ['0.4.0', '0.3.0', '0.2.0', '0.1.0'];
    for (const [index, cachedVersion] of versions.entries()) {
      await writeCache(cacheDir, `${prefix}${cachedVersion}`, live, CACHE_TTL_MS, timestamp + index);
      await writeCache(cacheDir, `${otherPrefix}${cachedVersion}`, other, CACHE_TTL_MS, timestamp + index);
    }
    const otherFiles = versions.map(cachedVersion => `${otherPrefix}${cachedVersion}.json`);
    expect((await fsAsync.readdir(cacheDir)).sort()).toEqual([
      ...otherFiles, ...versions.map(cachedVersion => `${prefix}${cachedVersion}.json`),
    ].sort());

    const rename = fsAsync.rename;
    const write = vi.spyOn(fsAsync, 'rename').mockImplementationOnce(async (from, to) => {
      await rename(from, to);
      await fsAsync.chmod(cacheDir, 0o755);
    });
    try {
      const result = await discover(cacheDir, logPath, {
        resolveProxyBin,
        spawnAndCollect: async () => ({ exitCode: 0, stdout: live, timedOut: false }),
      });

      expect(result).toMatchObject({ known: true, source: 'live' });
      expect((await fsAsync.readdir(cacheDir)).sort()).toEqual([
        ...otherFiles, `${prefix}0.1.0.json`, `${prefix}0.2.0.json`, `${prefix}${version}.json`,
      ].sort());
      expect((await fsAsync.stat(cacheDir)).mode & 0o7777).toBe(0o700);
    } finally {
      write.mockRestore();
    }
  });
});

it('writes one discovery log line with control characters replaced by spaces', async () => {
  await discovery.appendDiscoveryLog(logPath, '[model-discovery] parse failed: first\nsecond\rthird\tlast\x7f.');

  expect(await fsAsync.readFile(logPath, 'utf8')).toBe('[model-discovery] parse failed: first second third last .\n');
});

describe('discoverExternalModels — injectable deps (no real binary)', () => {
  it.each([true, false])('bypasses a warm catalog at picker open and keeps it if the read fails (%s)', async live => {
    await writeCache(cacheDir, `${CACHE_KEY_PREFIX}0.2.0`, VALID_PAYLOAD, CACHE_TTL_MS);
    const spawnAndCollect = vi.fn(async () => ({ exitCode: live ? 0 : 1, stdout: VALID_PAYLOAD, timedOut: false }));
    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({ ok: true, value: { binPath: '/fake/bin', npxWarning: false, version: '0.2.0' } }),
      spawnAndCollect,
    };
    const result = await discoverExternalModels(cacheDir, logPath, { ...deps, bypassCache: true });
    expect(spawnAndCollect).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ known: true, source: live ? 'live' : 'cache' });
  });
  it('returns known:false when resolveProxyBin returns an error (no binary)', async () => {
    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({ ok: false, error: 'routing runtime missing (MODULE_NOT_FOUND)' }),
    };
    const result = await discoverExternalModels(cacheDir, logPath, deps);
    expect(result.known).toBe(false);
  });

  it('returns known:false when spawnAndCollect returns exitCode != 0 and no cache', async () => {
    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: '/fake/bin/path', npxWarning: false, version: '0.2.0' },
      }),
      spawnAndCollect: async () => ({ exitCode: 1, stdout: '', timedOut: false }),
    };
    const result = await discoverExternalModels(cacheDir, logPath, deps);
    expect(result.known).toBe(false);
  });

  it('returns known:true from cache when fresh entry exists (no spawn needed)', async () => {
    // Write a fresh cache entry for version 0.2.0
    await writeCache(cacheDir, `${CACHE_KEY_PREFIX}0.2.0`, VALID_PAYLOAD, CACHE_TTL_MS);

    let spawnCalled = false;
    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: '/fake/bin', npxWarning: false, version: '0.2.0' },
      }),
      spawnAndCollect: async () => {
        spawnCalled = true;
        return { exitCode: 0, stdout: VALID_PAYLOAD, timedOut: false };
      },
    };
    const result = await discoverExternalModels(cacheDir, logPath, deps);
    expect(result.known).toBe(true);
    if (!result.known) return;
    expect(result.source).toBe('cache');
    // spawnAndCollect must NOT have been called — the cache hit short-circuited it
    expect(spawnCalled).toBe(false);
  });

  it('falls back to stale-cache when live spawn fails', async () => {
    // The stale lookup can use an expired entry after a live failure.
    await writeCache(cacheDir, `${CACHE_KEY_PREFIX}0.1.0`, VALID_PAYLOAD, 1);
    await new Promise((r) => setTimeout(r, 10));

    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: '/fake/bin', npxWarning: false, version: '0.2.0' },
      }),
      spawnAndCollect: async () => ({ exitCode: 1, stdout: '', timedOut: false }),
    };
    const result = await discoverExternalModels(cacheDir, logPath, deps);
    expect(result.known).toBe(true);
    if (!result.known) return;
    expect(result.source).toBe('stale-cache');
  });

  it('writes to cache on successful live spawn', async () => {
    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: '/fake/bin', npxWarning: false, version: '0.2.0' },
      }),
      spawnAndCollect: async () => ({ exitCode: 0, stdout: VALID_PAYLOAD, timedOut: false }),
    };
    await discoverExternalModels(cacheDir, logPath, deps);

    // After the call, the cache directory should contain a fresh entry
    const entries = fs.readdirSync(cacheDir);
    const cacheEntries = entries.filter(
      (e) => e.startsWith(CACHE_KEY_PREFIX) && e.endsWith('.json'),
    );
    expect(cacheEntries.length).toBeGreaterThan(0);
  });

  it('returns known:true with source:live on successful live spawn', async () => {
    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: '/fake/bin', npxWarning: false, version: '0.2.0' },
      }),
      spawnAndCollect: async () => ({ exitCode: 0, stdout: VALID_PAYLOAD, timedOut: false }),
    };
    const result = await discoverExternalModels(cacheDir, logPath, deps);
    expect(result.known).toBe(true);
    if (!result.known) return;
    expect(result.source).toBe('live');
    expect(result.rows.length).toBe(2);
  });

  it('never throws (AC-C8) — even when deps throw internally', async () => {
    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => {
        throw new Error('unexpected dep error');
      },
    };
    // Must resolve, never reject
    await expect(discoverExternalModels(cacheDir, logPath, deps)).resolves.toBeDefined();
    const result = await discoverExternalModels(cacheDir, logPath, deps);
    expect(result.known).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// T6: argv assertion — ALWAYS ['models', '--json']
// ---------------------------------------------------------------------------

describe('T6: spawnAndCollect is always called with argv = ["models", "--json", "--schema-version", "4"]', () => {
  it('passes exact argv ["models", "--json", "--schema-version", "4"] to spawnAndCollect', async () => {
    let capturedArgv: readonly string[] | undefined;

    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: '/fake/bin', npxWarning: false, version: 'test-only' },
      }),
      spawnAndCollect: async (opts) => {
        capturedArgv = opts.argv;
        return { exitCode: 1, stdout: '', timedOut: false };
      },
    };

    await discoverExternalModels(cacheDir, logPath, deps);
    expect(capturedArgv).toBeDefined();
    expect(Array.isArray(capturedArgv)).toBe(true);
    expect(capturedArgv).toEqual(['models', '--json', '--schema-version', '4']);
  });

  it('passes execPath = process.execPath to spawnAndCollect', async () => {
    let capturedExecPath: string | undefined;

    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: '/fake/bin', npxWarning: false, version: 'test-only' },
      }),
      spawnAndCollect: async (opts) => {
        capturedExecPath = opts.execPath;
        return { exitCode: 1, stdout: '', timedOut: false };
      },
    };

    await discoverExternalModels(cacheDir, logPath, deps);
    expect(capturedExecPath).toBe(process.execPath);
  });

  it('passes the model cache folder to spawnAndCollect', async () => {
    let capturedCwd: string | undefined;

    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: '/fake/bin', npxWarning: false, version: 'test-only' },
      }),
      spawnAndCollect: async (opts) => {
        capturedCwd = opts.cwd;
        return { exitCode: 1, stdout: '', timedOut: false };
      },
    };

    await discoverExternalModels(cacheDir, logPath, deps);
    expect(capturedCwd).toBe(cacheDir);
  });

  it('env does not contain ANTHROPIC_API_KEY (SEC-2 / scrubChildEnv)', async () => {
    let capturedEnv: NodeJS.ProcessEnv | undefined;

    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: '/fake/bin', npxWarning: false, version: 'test-only' },
      }),
      spawnAndCollect: async (opts) => {
        capturedEnv = opts.env;
        return { exitCode: 1, stdout: '', timedOut: false };
      },
    };

    // Temporarily inject a fake API key into process.env to make the test
    // meaningful — if scrubChildEnv were not called it would pass through.
    const origKey = process.env['ANTHROPIC_API_KEY'];
    process.env['ANTHROPIC_API_KEY'] = 'sk-fake-test-key';
    try {
      await discoverExternalModels(cacheDir, logPath, deps);
    } finally {
      if (origKey === undefined) {
        delete process.env['ANTHROPIC_API_KEY'];
      } else {
        process.env['ANTHROPIC_API_KEY'] = origKey;
      }
    }

    expect(capturedEnv).toBeDefined();
    expect(capturedEnv!['ANTHROPIC_API_KEY']).toBeUndefined();
  });

  it('env contains NO_COLOR=1 (suppresses ANSI in stdout)', async () => {
    let capturedEnv: NodeJS.ProcessEnv | undefined;

    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: '/fake/bin', npxWarning: false, version: 'test-only' },
      }),
      spawnAndCollect: async (opts) => {
        capturedEnv = opts.env;
        return { exitCode: 1, stdout: '', timedOut: false };
      },
    };

    await discoverExternalModels(cacheDir, logPath, deps);
    expect(capturedEnv).toBeDefined();
    expect(capturedEnv!['NO_COLOR']).toBe('1');
  });
});

// ---------------------------------------------------------------------------
// T12: pruneOldEntries keeps at most 3 entries
// ---------------------------------------------------------------------------

describe('T12: pruneOldEntries after live write', () => {
  it('keeps at most 3 external-models-v2-* entries, removing oldest by timestamp', async () => {
    // Write 5 stale entries with distinct timestamps
    for (let i = 0; i < 5; i++) {
      const version = `0.${i}.0`;
      await writeCache(cacheDir, `${CACHE_KEY_PREFIX}${version}`, VALID_PAYLOAD, CACHE_TTL_MS);
      // Ensure distinct timestamps (writeCache uses Date.now())
      await new Promise((r) => setTimeout(r, 5));
    }

    // Verify 5 entries exist before the discovery call
    const before = fs.readdirSync(cacheDir).filter(
      (e) => e.startsWith(CACHE_KEY_PREFIX) && e.endsWith('.json'),
    );
    expect(before.length).toBe(5);

    // Run discoverExternalModels with injectable deps so it does a "live" write
    // This triggers pruneOldEntries which should reduce to 3
    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: '/fake/bin', npxWarning: false, version: '1.0.0' },
      }),
      spawnAndCollect: async () => ({ exitCode: 0, stdout: VALID_PAYLOAD, timedOut: false }),
    };
    await discoverExternalModels(cacheDir, logPath, deps);

    // After pruning: exactly 3 entries remain (5 pre-seeded + 1 live write = 6 total;
    // pruneOldEntries keeps the 3 newest). toBeLessThanOrEqual(3) would pass even if
    // pruning deleted everything — toBe(3) proves pruning ran and kept the right count.
    const after = fs.readdirSync(cacheDir).filter(
      (e) => e.startsWith(CACHE_KEY_PREFIX) && e.endsWith('.json'),
    );
    expect(after.length).toBe(3);
  });

  it('keeps the 3 newest entries by embedded timestamp, not alphabetical order', async () => {
    // Write 4 entries; the newest should survive
    const versions = ['0.1.0', '0.2.0', '0.3.0', '0.4.0'];
    for (const v of versions) {
      await writeCache(cacheDir, `${CACHE_KEY_PREFIX}${v}`, VALID_PAYLOAD, CACHE_TTL_MS);
      await new Promise((r) => setTimeout(r, 5));
    }

    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: '/fake/bin', npxWarning: false, version: '1.0.0' },
      }),
      spawnAndCollect: async () => ({ exitCode: 0, stdout: VALID_PAYLOAD, timedOut: false }),
    };
    await discoverExternalModels(cacheDir, logPath, deps);

    const remaining = fs.readdirSync(cacheDir).filter(
      (e) => e.startsWith(CACHE_KEY_PREFIX) && e.endsWith('.json'),
    );
    // The 0.1.0 entry (oldest written) should be gone; 0.2.0, 0.3.0, 0.4.0, and
    // 1.0.0 compete for the 3 surviving slots — 0.1.0 must not be among them
    expect(remaining).not.toContain(`${CACHE_KEY_PREFIX}0.1.0.json`);
  });
});

// ---------------------------------------------------------------------------
// T1: Real-binary happy path (skip if routing runtime not installed)
// ---------------------------------------------------------------------------

describe('T1: Real-binary — discoverExternalModels with live runtime', () => {
  beforeAll(warmLiveRuntime, COLD_EXEC_WARM_HOOK_MS);

  it('returns known:true with live data when routing runtime is installed', async (ctx) => {
    // Resolve the real bin first — use vitest's ctx.skip() so the test reports SKIPPED
    // (not PASSED) when the runtime is absent. A bare `return` masks the skip as PASSED
    // and is a vacuous-green mechanism.
    const binResult = await resolveProxyBin();
    if (!binResult.ok) {
      if (binResult.error.includes('MODULE_NOT_FOUND') || binResult.error.includes('routing runtime')) {
        ctx.skip();
        return;
      }
      // Unexpected error — fail the test
      throw new Error(`resolveProxyBin failed unexpectedly: ${binResult.error}`);
    }

    // spawnLiveRuntime runs the production spawn options without the production
    // deadline, so machine load cannot turn a slow but correct exec into known:false.
    const result = await discoverExternalModels(cacheDir, logPath, liveRuntimeDeps);

    // The registry query needs no auth, relay or config file. T13 covers isolation
    // from user config. The fresh cache directory requires a live result.
    expect(result.known, discoveryLog()).toBe(true);
    if (!result.known) return; // TypeScript narrowing only
    expect(result.source).toBe('live');

    expect(result.subswitchVersion).toBe('0.18.0');
    expect([...result.families].map(([provider, names]) => [provider, [...names.keys()]])).toEqual([
      ['codex', ['astra', 'sol', 'terra', 'luna']], ['kimi', ['kimi', 'kimi-highspeed']],
      ['zai', ['glm', 'glm-flash']], ['agy', ['hydrogen', 'neon', 'carbon']], ['cursor', ['composer', 'grok']],
      ['devin', ['swe', 'fable', 'opus', 'sonnet', 'gemini', 'gpt', 'claude']],
    ]);
    // The new qualified-only rows take no bare line from another provider.
    expect(result.bareLines.get('gemini-4-hydrogen-high')?.provider).toBe('gemini');
    // A Devin model with a Claude family name stays, under its qualified name only.
    expect(result.rows.find(row => row.modelLine === 'devin:opus')).toMatchObject({
      provider: 'devin', family: 'opus', picker: true, routable: true, billing: 'subscription',
    });
    expect(buildModelChoices(result, 'routable').map(choice => choice.modelLine))
      .toEqual(expect.arrayContaining(['devin:opus', 'devin:sonnet', 'devin:fable', 'zai:glm', 'agy:hydrogen']));
    expect(result.rows.find(row => row.modelLine === 'cursor:opus')).toMatchObject({
      provider: 'cursor', family: 'opus', resolvedId: 'claude-opus-5-5', picker: false, routable: false, billing: 'paid-only',
    });
    expect(buildModelChoices(result, 'routable').map(choice => choice.modelLine)).not.toContain('gpt-5.5');

    const cacheFile = path.join(cacheDir, `${CACHE_KEY_PREFIX}0.18.0.json`);
    expect(fs.existsSync(cacheFile)).toBe(true);
    expect(fs.statSync(cacheFile).size).toBeLessThanOrEqual(64 * 1024);
    const envelope = parseRawEnvelope(fs.readFileSync(cacheFile, 'utf8'));
    assert(envelope !== null && typeof envelope.data === 'string');
    expect(Buffer.byteLength(envelope.data)).toBeLessThan(32 * 1024);
    const payload: unknown = JSON.parse(envelope.data);
    assert(payload !== null && typeof payload === 'object' && 'providers' in payload && Array.isArray(payload.providers));
    const ids = payload.providers.map((provider: unknown) => {
      assert(provider !== null && typeof provider === 'object' && 'id' in provider && typeof provider.id === 'string');
      return provider.id;
    });
    // Devflow does not offer this relay provider, so it has no table row.
    const unlisted = ['ollama'];
    expect(ids.filter((id) => id !== 'anthropic').sort()).toEqual([...Object.keys(ROUTING_PROVIDERS), ...unlisted].sort());
    expect(getExternalModelsCached(cacheDir)).toEqual({ ...result, source: 'cache' });
  }, LIVE_SPAWN_TEST_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// T3: Catalog commands use the model cache folder.
// ---------------------------------------------------------------------------

describe('T3: Catalog commands use the model cache folder', () => {
  beforeAll(warmLiveRuntime, COLD_EXEC_WARM_HOOK_MS);

  it.each([
    ['external', discoverExternalModels],
    ['Claude', discovery.discoverClaudeModels],
  ] as const)('keeps the live %s catalog unchanged by system temp settings', async (_name, discover) => {
    expect(await resolveProxyBin()).toMatchObject({ ok: true });
    const scratchTemp = path.join(tmpDir, 'system-temp');
    await fsAsync.mkdir(scratchTemp, { mode: 0o700 });
    vi.stubEnv('TMPDIR', scratchTemp);
    try {
      expect(os.tmpdir()).toBe(scratchTemp);
      const before = await discover(cacheDir, logPath, liveRuntimeDeps);
      assert(before.known, discoveryLog());
      expect(before.source).toBe('live');
      expect(('families' in before ? before.families : before.aliasToId).size).toBeGreaterThan(0);

      await fsAsync.writeFile(path.join(scratchTemp, 'subswitch.config.json'), JSON.stringify({
        providers: { codex: { aliases: { 'temp-only-alias': 'gpt-6.1-terra' } } },
        codexIngress: { claude: { aliases: { opus: 'claude-temp-only' } } },
      }));
      const after = await discover(path.join(tmpDir, 'fresh-cache'), logPath, liveRuntimeDeps);
      expect(after, discoveryLog()).toEqual(before);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 2 * LIVE_SPAWN_TEST_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// T2: Real-binary stub — hostile SUBSWITCH_CONFIG is stripped from child env
// (discrete test closing the gap noted in prior phase)
// ---------------------------------------------------------------------------

describe('T2: Real-binary stub — hostile SUBSWITCH_CONFIG stripped from child env', () => {
  it(
    'SUBSWITCH_CONFIG is absent from the child env even when set in the parent process',
    async () => {
      if (process.platform === 'win32') return; // shell scripts not available on win32

      // Shell script: exits 0 if SUBSWITCH_CONFIG is absent in env (stripping worked),
      // exits 2 if it leaked through. Either way stdout is empty (not valid models JSON)
      // so discoverExternalModels returns known:false regardless.
      // Real binary — not a vitest mock returning a fixed exit code.
      const stubContent = [
        '#!/bin/sh',
        '[ -z "$SUBSWITCH_CONFIG" ] && exit 0',
        'exit 2',
      ].join('\n') + '\n';
      const stub = await writeStubScript(tmpDir, 'stub-t2-env-check.sh', stubContent);

      // Write a plausible hostile legacy config to point SUBSWITCH_CONFIG at
      const hostileConfigPath = path.join(tmpDir, 't2-legacy-config.json');
      await fsAsync.writeFile(
        hostileConfigPath,
        JSON.stringify({ port: 4141, models: [] }),
        'utf-8',
      );

      // Temporarily inject the hostile config into process.env so scrubChildEnv has
      // something real to strip. If it fails to strip, the child will see it.
      const origVal = process.env['SUBSWITCH_CONFIG'];
      process.env['SUBSWITCH_CONFIG'] = hostileConfigPath;

      let childExitCode: number | undefined;
      try {
        // onExitCode callback captures the raw child exit code so we can distinguish
        // exit 0 (SUBSWITCH_CONFIG absent → stripping worked) from exit 2 (leaked).
        const deps = shellDeps(stub, (code) => { childExitCode = code; });

        const result = await discoverExternalModels(cacheDir, logPath, deps);
        // The stub exits 0 (absent) → empty stdout, JSON parse fails → known:false.
        // The stub exits 2 (present) → exitCode != 0 → known:false.
        // Either way known:false; the discriminator is childExitCode.
        expect(result.known).toBe(false);
      } finally {
        if (origVal === undefined) {
          delete process.env['SUBSWITCH_CONFIG'];
        } else {
          process.env['SUBSWITCH_CONFIG'] = origVal;
        }
      }

      // Exit code 0 → SUBSWITCH_CONFIG was absent from child env (stripping worked).
      // Exit code 2 → leaked through (test failure).
      expect(childExitCode).toBe(0);
    },
    10_000,
  );
});

// ---------------------------------------------------------------------------
// T13: Real-binary — the runtime's user-level config never reaches discovery
// (D-EFR-6; the installed runtime, not a stub, reads the file)
// ---------------------------------------------------------------------------

describe('T13: Real-binary — user-level runtime config is isolated from discovery (D-EFR-6)', () => {
  beforeAll(warmLiveRuntime, COLD_EXEC_WARM_HOOK_MS);

  /**
   * Run discovery against the installed runtime with HOME pointed at a temp home
   * whose `.config/subswitch/config.json` holds `userConfig`. HOME is one of the
   * scrubChildEnv allowlisted vars, so the child resolves its user config from it.
   */
  async function discoverWithUserConfig<T>(userConfig: string,
    discover: (...args: Parameters<typeof discoverExternalModels>) => Promise<T>): Promise<T> {
    const home = path.join(tmpDir, 'home');
    await fsAsync.mkdir(path.join(home, '.config', 'subswitch'), { recursive: true });
    await fsAsync.writeFile(path.join(home, '.config', 'subswitch', 'config.json'), userConfig, 'utf-8');
    const origHome = process.env['HOME'];
    process.env['HOME'] = home;
    try {
      return await discover(cacheDir, logPath, liveRuntimeDeps);
    } finally {
      if (origHome === undefined) {
        delete process.env['HOME'];
      } else {
        process.env['HOME'] = origHome;
      }
    }
  }

  async function skipWithoutRuntime(ctx: { skip: () => void }): Promise<boolean> {
    const binResult = await resolveProxyBin();
    if (binResult.ok) return false;
    if (binResult.error.includes('MODULE_NOT_FOUND') || binResult.error.includes('routing runtime')) {
      ctx.skip();
      return true;
    }
    throw new Error(`resolveProxyBin failed unexpectedly: ${binResult.error}`);
  }

  it.each([
    ['external', discoverExternalModels],
    ['Claude', discovery.discoverClaudeModels],
  ] as const)('a malformed user-level config does not fail the %s catalog', async (_name, discover) => {
    expect(await resolveProxyBin()).toMatchObject({ ok: true });
    const result = await discoverWithUserConfig<ExternalModelCatalog | discovery.ClaudeModelsCatalog>('{"not": "closed"', discover);

    expect(result, discoveryLog()).toMatchObject({ known: true, source: 'live' });
  }, LIVE_SPAWN_TEST_TIMEOUT_MS);

  it('aliases from a user-level config are not offered — the relay never routes them', async (ctx) => {
    if (await skipWithoutRuntime(ctx)) return;

    const result = await discoverWithUserConfig(
      JSON.stringify({ providers: { codex: { aliases: { 'user-only-alias': 'gpt-5.6-terra' } } } }),
      discoverExternalModels,
    );

    assert(result.known, discoveryLog());
    expect(result.source).toBe('live');
    expect(result.rows.map(row => row.modelLine)).not.toContain('user-only-alias');
  }, LIVE_SPAWN_TEST_TIMEOUT_MS);

  it('keeps the built-in Claude aliases with a user-level alias override', async () => {
    expect(await resolveProxyBin()).toMatchObject({ ok: true });
    const result = await discoverWithUserConfig(
      JSON.stringify({ codexIngress: { claude: { aliases: { opus: 'claude-user-only' } } } }),
      discovery.discoverClaudeModels,
    );

    assert(result.known, discoveryLog());
    expect(result.source).toBe('live');
    expect(result.aliasToId.get('opus')).toBe('claude-opus-5-6');
    expect(result.aliasToId.get('sonnet')).toBe('claude-sonnet-5-6');
    expect(result.ids).not.toContain('claude-user-only');
  }, LIVE_SPAWN_TEST_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// Shared utilities for real-binary shell-stub tests (T2, T3, T4, AC-P8)
// Real spawned processes, not vitest mocks.
// ---------------------------------------------------------------------------

/**
 * Write a short shell script to a temp path and make it executable.
 * Returns the path to the script.
 */
async function writeStubScript(tmpDir: string, name: string, content: string): Promise<string> {
  const scriptPath = path.join(tmpDir, name);
  await fsAsync.writeFile(scriptPath, content, { mode: 0o755 });
  return scriptPath;
}

/**
 * Build ModelDiscoveryDeps that runs a real shell script via spawnSync.
 * A real spawned process is used — not a vitest mock that
 * always returns a fixed exit code without touching OS spawn or pipe plumbing.
 *
 * Previously defined inside the T4 describe block (unreachable from T2/T3).
 * Hoisted to module scope so all shell-stub suites share one definition.
 *
 * @param stubPath Path to the shell script stub to execute
 * @param onExitCode Optional callback receiving the raw child exit code.
 *   Used by T2 to distinguish exit 0 (env stripped) from exit 2 (env leaked).
 */
function shellDeps(stubPath: string, onExitCode?: (code: number) => void): ModelDiscoveryDeps {
  return {
    resolveProxyBin: async () => ({
      ok: true,
      value: { binPath: stubPath, npxWarning: false, version: '0.2.0' },
    }),
    spawnAndCollect: async (opts) => {
      const { spawnSync } = await import('child_process');
      const out = spawnSync('sh', [opts.binPath], {
        encoding: 'utf-8',
        timeout: SPAWN_TIMEOUT_MS + 1_000,
        env: opts.env as Record<string, string>,
        cwd: opts.cwd,
      });
      onExitCode?.(out.status ?? -1);
      return {
        exitCode: out.status ?? 1,
        stdout: out.stdout ?? '',
        timedOut: out.signal === 'SIGTERM' || out.signal === 'SIGKILL',
      };
    },
  };
}

/**
 * Assert that a SIGTERM-ignoring stub wrote its PID and that the process is now dead.
 * The PID file is the proof that the stub ran at all: without it, "no live process" is
 * trivially true and the SIGKILL escalation was never exercised. A missing file is
 * almost always a cold start of node that ran past the production deadline (see
 * useSigtermIgnoringStub). Production fires SIGKILL on an unref()'d timer SIGKILL_GRACE_MS after
 * discoverExternalModels returns, so the caller waits for it to land before this check.
 */
function expectStubKilled(pidFile: string): void {
  expect(
    fs.existsSync(pidFile),
    `the stub never wrote ${pidFile}: it did not start before the production deadline (a cold start of node), so the SIGKILL check would prove nothing`,
  ).toBe(true);
  const pid = parseInt(fs.readFileSync(pidFile, 'utf-8').trim(), 10);
  expect(Number.isInteger(pid) && pid > 0, `the stub PID file does not hold a PID: ${pidFile}`).toBe(true);
  let stillAlive = false;
  try {
    process.kill(pid, 0); // throws ESRCH if dead
    stillAlive = true;
  } catch {
    // ESRCH — expected: process is dead
  }
  expect(stillAlive, `stub process ${pid} is still alive after the SIGKILL grace period`).toBe(false);
}

/** Deps for a stub run through the production spawn: only the bin resolver is injected. */
function productionSpawnDeps(stubPath: string): ModelDiscoveryDeps {
  return {
    resolveProxyBin: async () => ({
      ok: true,
      value: { binPath: stubPath, npxWarning: false, version: '0.2.0' },
    }),
    // No spawnAndCollect — production buildRealSpawnAndCollect runs
  };
}

describe('SPAWN_TIMEOUT_MS — production deadline floor', () => {
  // The routing runtime's first exec took 1.0-5.4 s on a loaded machine (see
  // SPAWN_TIMEOUT_MS in model-discovery.ts). Every timing bound in this file derives from
  // the constant, so only this assertion fails when the value is cut back.
  const SPAWN_TIMEOUT_FLOOR_MS = 6_000;

  it('is at least 6 s, so a cold first exec of the routing runtime is not reported as unknown', () => {
    expect(
      SPAWN_TIMEOUT_MS,
      'SPAWN_TIMEOUT_MS must outlast the cold start of the routing runtime (up to 5.4 s measured); a shorter deadline reports an installed runtime as unknown',
    ).toBeGreaterThanOrEqual(SPAWN_TIMEOUT_FLOOR_MS);
  });
});

describe('T14: Production spawn — exit-0 stdout becomes a live catalog (no spawnAndCollect injection)', () => {
  // The production success path (child exits 0, stdout returned) has no other test: T1 and
  // T13 inject a local spawn, T3 and T2 inject spawnSync, and the stubs in T4 and AC-P8
  // never exit 0. Each stub is written once, in setup, and run once there as that exact
  // file, so the run under the 6 s production deadline is not the first exec of a new file.
  const payload = `${VALID_PAYLOAD}\n`;
  const chunkSize = Math.ceil(payload.length / 4);
  const chunks = [0, 1, 2, 3].map((i) => payload.slice(i * chunkSize, (i + 1) * chunkSize));
  const stubs = {
    // Prints the whole payload in one write.
    single: `process.stdout.write(${JSON.stringify(payload)});\n`,
    // Each chunk is flushed before the next timer is armed, so the parent reads the
    // payload as separate 'data' events, not as one buffer.
    chunked:
      [
        `const chunks = ${JSON.stringify(chunks)};`,
        'let i = 0;',
        'const next = () => {',
        '  process.stdout.write(chunks[i], () => {',
        '    i += 1;',
        '    if (i < chunks.length) setTimeout(next, 25);',
        '  });',
        '};',
        'next();',
      ].join('\n') + '\n',
  };
  const stubPaths = { single: '', chunked: '' };
  let stubDir = '';

  beforeAll(async () => {
    stubDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'devflow-model-discovery-t14-stub-'));
    stubPaths.single = await writeStubScript(stubDir, 'stub-t14-exit0.js', stubs.single);
    stubPaths.chunked = await writeStubScript(stubDir, 'stub-t14-chunked.js', stubs.chunked);
    await Promise.all([
      warmNodeExec(stubPaths.single, 'T14 single-payload stub'),
      warmNodeExec(stubPaths.chunked, 'T14 chunked stub'),
    ]);
  }, COLD_EXEC_WARM_HOOK_MS);

  afterAll(async () => {
    await fsAsync.rm(stubDir, { recursive: true, force: true });
  });

  const STUB_TEST_TIMEOUT_MS = SPAWN_TIMEOUT_MS + SIGKILL_GRACE_MS + 5_000;

  async function expectLiveCatalog(stub: string): Promise<void> {
    const result = await discoverExternalModels(cacheDir, logPath, productionSpawnDeps(stub));

    // cacheDir is fresh (beforeEach) and holds no stale entry, so known:true with
    // source:'live' can only come from the stdout the production spawn collected.
    expect(result.known, discoveryLog()).toBe(true);
    if (!result.known) return; // TypeScript narrowing only
    expect(result.source).toBe('live');
    expect(result.rows.map(row => row.resolvedId)).toEqual(['gpt-5.6-sol', 'gpt-5.4-terra']);
    // The raw stdout was cached under the stub's version key.
    expect(fs.readdirSync(cacheDir)).toContain(`${CACHE_KEY_PREFIX}0.2.0.json`);
  }

  it('a stub that prints the payload and exits 0 → known:true, source:live', async () => {
    await expectLiveCatalog(stubPaths.single);
  }, STUB_TEST_TIMEOUT_MS);

  it('a stub that writes the payload in several chunks → the chunks are joined into one live catalog', async () => {
    await expectLiveCatalog(stubPaths.chunked);
  }, STUB_TEST_TIMEOUT_MS);
});

describe('T4: Real-binary stub — stale-cache fallback on spawn failure', () => {
  beforeAll(warmNodeStub, COLD_EXEC_WARM_HOOK_MS);
  const sigtermStub = useSigtermIgnoringStub();

  // Use a different cache key from the stubs (0.2.0) to avoid a fresh-cache hit.
  // The stale lookup can use a valid entry from another version after a live failure.
  beforeEach(async () => {
    await writeCache(cacheDir, `${CACHE_KEY_PREFIX}stale`, VALID_PAYLOAD, CACHE_TTL_MS);
  });

  // Thin wrapper so T4 tests read as runShellStub(shellDeps(stub)) rather than
  // repeating discoverExternalModels(cacheDir, logPath, deps) at every call site.
  async function runShellStub(
    deps: ModelDiscoveryDeps,
  ): ReturnType<typeof discoverExternalModels> {
    return discoverExternalModels(cacheDir, logPath, deps);
  }

  it('exit-1 → stale-cache (unconditional)', async () => {
    if (process.platform === 'win32') return;

    const stub = await writeStubScript(tmpDir, 'stub-t4-exit1.sh', '#!/bin/sh\nexit 1\n');
    const result = await runShellStub(shellDeps(stub));

    // Stale pre-seeded and valid → must return known:true, source:'stale-cache'
    expect(result.known).toBe(true);
    if (result.known) {
      expect(result.source).toBe('stale-cache');
    }
  });

  it('garbage stdout (binary noise) with exit-0 → stale-cache (unconditional)', async () => {
    if (process.platform === 'win32') return;

    // Emit null bytes + non-UTF-8 noise — parseModelsJson rejects it
    const stub = await writeStubScript(
      tmpDir,
      'stub-t4-garbage.sh',
      '#!/bin/sh\nprintf "\\x00\\xff\\xfe garbage\\n"\nexit 0\n',
    );
    const result = await runShellStub(shellDeps(stub));

    expect(result.known).toBe(true);
    if (result.known) {
      expect(result.source).toBe('stale-cache');
    }
  });

  it('schemaVersion:2 (unsupported) → stale-cache (unconditional)', async () => {
    if (process.platform === 'win32') return;

    const badPayload = JSON.stringify({
      schemaVersion: 2,  // schema 2 is not the external catalog
      kind: 'models',
      providers: [],
      models: [],
    });
    const stub = await writeStubScript(
      tmpDir,
      'stub-t4-schema2.sh',
      `#!/bin/sh\necho '${badPayload}'\nexit 0\n`,
    );
    const result = await runShellStub(shellDeps(stub));

    expect(result.known).toBe(true);
    if (result.known) {
      expect(result.source).toBe('stale-cache');
    }
  });

  it('{} payload (missing required fields) → stale-cache (unconditional)', async () => {
    if (process.platform === 'win32') return;

    const stub = await writeStubScript(
      tmpDir,
      'stub-t4-empty.sh',
      `#!/bin/sh\necho '{}'\nexit 0\n`,
    );
    const result = await runShellStub(shellDeps(stub));

    expect(result.known).toBe(true);
    if (result.known) {
      expect(result.source).toBe('stale-cache');
    }
  });

  it('SIGTERM-ignoring child killed by SIGKILL → stale-cache (production spawn path)', async () => {
    // This case uses the PRODUCTION buildRealSpawnAndCollect (no spawnAndCollect injection)
    // so the actual SIGTERM→SIGKILL escalation logic in model-discovery.ts is exercised.
    // Stub is a .js file so production can run it as: process.execPath [stub, 'models', '--json'].
    //
    // The stub writes its own PID so we can verify it is genuinely dead after the test.
    // Production's SIGKILL fires on an unref()'d timer that runs SIGKILL_GRACE_MS after
    // discoverExternalModels returns. Without this check a leaked stub could accumulate
    // over multiple runs and stretch the suite from ~24s to 40+ minutes (real incident,
    // feature KB 'Leaked stub relays' gotcha).
    const { stub, pidFile } = sigtermStub();

    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: stub, npxWarning: false, version: '0.2.0' },
      }),
      // No spawnAndCollect — production buildRealSpawnAndCollect runs
    };

    const before = Date.now();
    const result = await discoverExternalModels(cacheDir, logPath, deps);
    const elapsed = Date.now() - before;

    // Stale pre-seeded and valid → must return known:true, source:'stale-cache'
    expect(result.known).toBe(true);
    if (result.known) {
      expect(result.source).toBe('stale-cache');
    }
    // Must return within: SPAWN_TIMEOUT_MS + SIGKILL_GRACE_MS + 2s headroom
    const upperBound = SPAWN_TIMEOUT_MS + SIGKILL_GRACE_MS + 2_000;
    expect(elapsed).toBeLessThan(upperBound);

    // Verify the child is genuinely dead. Production fires SIGKILL on an unref()'d
    // timer SIGKILL_GRACE_MS after discoverExternalModels returns — wait for it to land,
    // then probe with signal 0 (throws ESRCH when the process is gone). Mirrors AC-P8.
    await new Promise((r) => setTimeout(r, SIGKILL_GRACE_MS + 500));
    expectStubKilled(pidFile);
  }, SPAWN_TIMEOUT_MS + SIGKILL_GRACE_MS + 5_000);

  it('300KB payload exceeds STDOUT_CAP → overflow kill → stale-cache (production path)', async () => {
    // Tests the STDOUT_CAP (262144) overflow path in buildRealSpawnAndCollect.
    // The production data handler kills the child when stdout > STDOUT_CAP.
    // Result: exitCode:1, stdout:'', timedOut:false → stale-cache fallback.
    // Real .js process writing real bytes, not a mock that pretends.
    const stubContent = [
      '// 300KB overflow stub (T4)',
      '// Write > STDOUT_CAP (262144) bytes. Hold alive for SIGTERM after overflow kill.',
      'process.stdout.write("A".repeat(263000));',
      'process.on("SIGTERM", () => process.exit(1));',
      'setInterval(() => {}, 1000);',
    ].join('\n') + '\n';
    const stub = await writeStubScript(tmpDir, 'stub-t4-overflow.js', stubContent);

    const deps: ModelDiscoveryDeps = {
      resolveProxyBin: async () => ({
        ok: true,
        value: { binPath: stub, npxWarning: false, version: '0.2.0' },
      }),
      // No spawnAndCollect — production path exercises STDOUT_CAP handling
    };

    const result = await discoverExternalModels(cacheDir, logPath, deps);

    expect(result.known).toBe(true);
    if (result.known) {
      expect(result.source).toBe('stale-cache');
    }
  }, SPAWN_TIMEOUT_MS + SIGKILL_GRACE_MS + 5_000);
});

describe('AC-P8: SIGTERM + SIGKILL escalation on timeout', () => {
  const sigtermStub = useSigtermIgnoringStub();

  it(
    'discoverExternalModels returns known:false (not hang) when process ignores SIGTERM',
    async () => {
      if (process.platform === 'win32') return;

      // .js stub: production spawns it as `process.execPath [stub] models --json`.
      // It writes its own PID, ignores SIGTERM, and hangs. Production must SIGKILL it.
      // No spawnAndCollect injection — the real buildRealSpawnAndCollect path runs.
      const { stub, pidFile } = sigtermStub();

      const deps: ModelDiscoveryDeps = {
        resolveProxyBin: async () => ({
          ok: true,
          value: { binPath: stub, npxWarning: false, version: 'test-only' },
        }),
        // No spawnAndCollect — production buildRealSpawnAndCollect runs SIGTERM→SIGKILL
      };

      const before = Date.now();
      const result = await discoverExternalModels(cacheDir, logPath, deps);
      const elapsed = Date.now() - before;

      // Must return known:false (timed-out spawn, no stale cache pre-seeded in this describe)
      expect(result.known).toBe(false);

      // Must return within: SPAWN_TIMEOUT_MS + SIGKILL_GRACE_MS + 2s headroom
      const upperBound = SPAWN_TIMEOUT_MS + SIGKILL_GRACE_MS + 2_000;
      expect(elapsed).toBeLessThan(upperBound);

      // Wait for SIGKILL to land (unreffed timer in production fires SIGKILL_GRACE_MS
      // after discoverExternalModels returns; add 500ms margin).
      await new Promise((r) => setTimeout(r, SIGKILL_GRACE_MS + 500));
      expectStubKilled(pidFile);
    },
    // Total budget: twice (SPAWN_TIMEOUT_MS + SIGKILL_GRACE_MS) + 3.5s. The body needs the
    // deadline plus SIGKILL_GRACE_MS + 500ms; the rest is margin for a loaded machine.
    (SPAWN_TIMEOUT_MS + SIGKILL_GRACE_MS) * 2 + 3_500,
  );
});
