/**
 * devflow proxy — Enable, disable, and check status of external model routing
 * (GPT models via your OpenAI/Codex subscription).
 *
 * CLI-layer module; all core logic lives in src/core/proxy-state.ts
 *   and src/core/agent-models.ts.
 * Never process.exit() inside a finally-guarded scope (it would skip the finally);
 *   use return from the async action handler for all early-exit paths.
 * Hook output strings use fixed templates; port number interpolation
 *   is acceptable (digit-validated integer, not user-controlled content).
 *
 * Branding note: "subswitch" must NEVER appear in user-visible strings. Internal
 * identifiers (SUBSWITCH_CONFIG env var, health body checks) are fine.
 */

import { Command, Option } from 'commander';
import { promises as fs, readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import * as path from 'path';
import { execFile, spawn as cpSpawn } from 'child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import * as p from '@clack/prompts';
import color from 'picocolors';
import { isClaudeConfigPath } from '../../core/paths.js';
import {
  readProxyState,
  applyExplicitBlockChange,
  readRoutingProviders,
  readRoutingBase,
  readRoutingRules,
  followedUserRuleConflict,
  sameRoutingEntry,
  writeRoutingConfigHot,
  writeProxyState,
  buildProxyState,
  recordTrustedEntries,
  writeRoutingConfig,
  routingConfigWriteMessage,
  proxyBaseUrl,
  classifyProxyBaseUrl,
  readProxyEnvState,
  proxyJsonExists,
  resolveProxyBin,
  DEFAULT_PROXY_PORT,
} from '../../core/proxy-state.js';
import { DOCTOR_UNKNOWN_MESSAGE, runDoctorJson, type DoctorError, type DoctorResult } from '../../core/doctor-json.js';
import { liveRouteState, realHttpGet, realProbeTcp, verifyRelayIdentity, type LiveRouteState, type RelayIdentity, type RelayIdentityDeps,
  type RelayProbe } from '../../core/relay-identity.js';
import { proveOwnedRelay, readPidFile, realResolveListeningPid, RELAY_PID_POLICY, relayStartRecord } from '../../core/relay-ownership.js';
import { findStartedRelay, restoreRelayPidRecord } from '../../core/relay-pid-record.js';
import { realColdSwapDeps, releaseColdSwapClaim, runColdSwapLocked, waitForIdleRelay, type StartResult } from '../../core/relay-cold-swap.js';
import { RELAY_WAIT_NOTICE, recordedRelayUpgrade, relayFailedReason, retireRelayUpgradeAfterEnableLocked, runRelayUpgradeLocked,
  type Target } from '../../core/relay-upgrade.js';
import { proxySwapWaitOptions, proxyUpdateLockMessage, withProxyUpdateLock, type ProxyUpdateLock } from '../../core/proxy-update-lock.js';
import {
  CODE_MODE_READ_FAILURE,
  PROXY_ENABLE_REFUSAL,
  codeModeBlockers,
  codeModeManifestSignals,
  isCodeModeOn,
  isProxyOn,
  isTrafficOn,
  readCodeModeSignals,
  readSettingsEnv,
} from '../../core/code-mode.js';
import { syncManifestFeature } from '../../core/manifest.js';
import { readGateManifest } from '../../core/gate-level.js';
import { readSettingsFile, readSettingsForUpdate, writeFileAtomicExclusive, writeSettingsFileAtomic } from '../../core/fs-atomic.js';
import { scrubChildEnv, openProxyLog, rotateProxyLogIfLarge, appendProxyLog, logProxyDiagnostic } from '../../core/proxy-log.js';
import { cleanupProviderState, hasOwnedRoutingRules, refreshLocked, refreshProviderState, repairOwnedRouting,
  sameRoutingListener, type ProviderRefreshEffects } from '../../core/provider-refresh.js';
import { readProviderView, type ProviderView, type ProviderViewRow } from '../../core/provider-fallback.js';
import { INSTALLED_LABEL } from '../../core/provider-sign-in.js';
import { showRoutingNotices } from '../../core/routing-notices.js';
import { OVERRIDE_FILE, readOverride, unreadableOverrideMessage, writeOverride, type OverrideMap } from '../../core/proxy-providers-override.js';
import { readOwnFileSync } from '../../core/read-own-file.js';
import { describeEchoedValue } from '../../core/echo-value.js';
import { describeRoutingRules, fallbackTargetsAuthorized } from '../../core/fallback-rules.js';
import { buildModelChoices } from '../../core/model-choices.js';
import {
  reapplyAgentMappingLocked,
  resetCursorRouteFilesLocked,
  agentOnlyMapping,
  countExternalMappedAgents,
  readAgentMapping,
} from '../../core/agent-models.js';
import {
  getExternalModelsCached,
  providerOfEntry,
  type ExternalModelCatalog,
} from '../../core/model-discovery.js';
import { ACCESS_WORDS, CURSOR_ROUTE_GONE, isOptInProviderId, isRoutingProviderId, OLD_RELAY_NOTICE, providerSetupLines, ROUTE_RESET_FAILED, ROUTING_PROVIDERS, showsProviderLine, stillOnInRelayLine,
  type OptInProviderId, type RelayOn, type RoutingProviderId } from '../../core/routing-providers.js';
import { modelCacheDir } from '../../core/cache.js';
import { formatLinksSummary } from './install-report.js';
import {
  getClaudeDirectory,
  getDevFlowDirectory,
  getHomeDirectory,
} from '../../targets/claude-code/claude-paths.js';
import { getInstallTarget } from '../../targets/claude-code/install-targets.js';
import { limitHere } from '../../core/windows-limits.js';
import {
  devflowHookOwner,
  ensureHook,
  hasHook,
  removeHooks,
  runHookCommand,
  type Settings,
} from '../../targets/claude-code/hooks.js';

export { readProxyEnvState } from '../../core/proxy-state.js';

// ─── Result type (local pattern) ──────────────────────────────────────────────

type Result<T, E = string> = { ok: true; value: T } | { ok: false; error: E };

function Ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

function Err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

// ─── Constants ────────────────────────────────────────────────────────────────

/** The run-hook marker of the ensure-proxy hook. */
const PROXY_HOOK_MARKER = 'ensure-proxy';

/**
 * D-EXACT-HOOK-OWNER: the ensure-proxy hook is devflow's only when its command ends
 * in `/scripts/hooks/run-hook ensure-proxy` (hooks.ts), under any directory — the one
 * form it has ever been registered in. A user's hook that merely mentions the word
 * is theirs.
 */
const isProxyHook = devflowHookOwner([PROXY_HOOK_MARKER]);

/** The events the ensure-proxy hook is registered on. */
const PROXY_HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit'] as const;

/** Bound the version probe without using a shell wrapper. */
const RELAY_VERSION_TIMEOUT_MS = 1500;
/** Deadline for the detach launcher to report readiness. */
const RELAY_DETACH_DEADLINE_MS = 12_000;
/** Limit of the launcher output that goes to proxy.log (the same as in ensure-proxy). */
const RELAY_DETACH_OUTPUT_MAX = 2048;
const execFileAsync = promisify(execFile);
/**
 * Maximum number of relay port probes during the CLI spawn wait (5s at 100ms each).
 *
 * The ensure-proxy hook uses a larger budget (80×0.1s = 8s) — this difference is
 * intentional:
 *   - CLI (--enable): the user is waiting at an interactive terminal. 5s is the
 *     maximum comfortable wait; a cold relay start typically completes in <2s.
 *   - Hook (ensure-proxy): the hook fires inside a 15-second platform timeout. The
 *     relay may be starting from a cold OS state (first session after reboot) where
 *     5s is too short. 8s gives a wider revival window while leaving 7s of headroom
 *     before the platform kills the hook.
 */
const RELAY_SPAWN_MAX_PROBES = 50;
/** Interval between relay port probes during the CLI spawn wait (ms). */
const RELAY_SPAWN_PROBE_INTERVAL_MS = 100;
/** TCP connect timeout for each relay port probe during the CLI spawn wait (ms). */
const RELAY_SPAWN_PER_PROBE_TIMEOUT_MS = 500;

// ─── Version helper ───────────────────────────────────────────────────────────

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let _cachedVersion: string | null | undefined;
function getDevflowVersion(): string | null {
  if (_cachedVersion !== undefined) return _cachedVersion;
  try {
    // dist/cli/commands/ → ../../.. → repo root
    const pkg = JSON.parse(readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf-8')) as Record<string, unknown>;
    _cachedVersion = typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    _cachedVersion = null;
  }
  return _cachedVersion;
}

// ─── Internal object helpers (used for single-pass atomic settings write) ────

/**
 * D-P4-1: Env var paired with ANTHROPIC_BASE_URL so Claude Code does not enforce
 * its conservative context-window limit on relay-routed (non-Claude-model) sessions.
 * Stripped together with the URL — always governed by URL ownership, never independently.
 */
const UNKNOWN_MODEL_WINDOW_ENV = 'CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT';

/**
 * Mutate a parsed Settings object in place: set ANTHROPIC_BASE_URL to our relay
 * and set UNKNOWN_MODEL_WINDOW_ENV to '1'.
 *
 * D-P4-1: Each condition is evaluated independently (no short-circuit that
 * skips the second write when the first reports no change).
 *
 * Returns true when the object was changed by either assignment.
 */
function _applyProxyEnvToObject(settings: Settings, port: number): boolean {
  const s = settings as Record<string, unknown>;
  s.env = (s.env as Record<string, unknown> | undefined) ?? {};
  const env = s.env as Record<string, unknown>;
  const newUrl = proxyBaseUrl(port);
  // D-P4-1: evaluate each condition independently before combining (no short-circuit)
  const urlChanged = env.ANTHROPIC_BASE_URL !== newUrl;
  const windowVarChanged = env[UNKNOWN_MODEL_WINDOW_ENV] !== '1';
  env.ANTHROPIC_BASE_URL = newUrl;
  env[UNKNOWN_MODEL_WINDOW_ENV] = '1';
  return urlChanged || windowVarChanged;
}

/**
 * Mutate a parsed Settings object in place: remove UNKNOWN_MODEL_WINDOW_ENV
 * unconditionally (Devflow is its only producer — there is no foreign value to protect),
 * and remove ANTHROPIC_BASE_URL only when it exactly matches our relay on the given
 * managed port.
 *
 * Scoped to `managedPort` so a user's own localhost gateway (LiteLLM,
 * local Ollama proxy, etc.) on ANY other port is never clobbered.
 * The caller is responsible for passing the port Devflow currently owns:
 *   - disable path  → proxy.json.port (or DEFAULT_PROXY_PORT)
 *   - init path     → proxy.json.port after the preflight block
 *   - enable path   → the new port being applied (followed immediately by _applyProxyEnvToObject)
 *   - uninstall     → proxy.json.port (or DEFAULT_PROXY_PORT)
 *
 * D-P4-1: URL ownership gates the URL delete only; the window var is always ours to
 * remove. Each outcome is evaluated into a local and OR-ed
 * afterwards — never short-circuit composed inline.
 *
 * Returns true when the object was changed by either deletion.
 */
function _stripProxyEnvFromObject(settings: Settings, managedPort: number): boolean {
  const s = settings as Record<string, unknown>;
  const env = s.env as Record<string, unknown> | undefined;
  if (!env) return false;

  // D-STRIP-1: every REMOVAL caller (init, uninstall, runDisable) first proves Devflow
  // managed the proxy — `proxyJsonExists()` — and the enable caller is taking ownership
  // of the key anyway, so reaching this line means the value is Devflow's to remove.
  // Removal is therefore unconditional: unlike ANTHROPIC_BASE_URL (port-scoped below),
  // this key has no foreign value to protect.
  const hadWindowVar = env[UNKNOWN_MODEL_WINDOW_ENV] !== undefined;
  delete env[UNKNOWN_MODEL_WINDOW_ENV];

  let removedUrl = false;
  if (
    typeof env.ANTHROPIC_BASE_URL === 'string' &&
    env.ANTHROPIC_BASE_URL === proxyBaseUrl(managedPort)
  ) {
    delete env.ANTHROPIC_BASE_URL;
    removedUrl = true;
  }

  if (Object.keys(env).length === 0) delete s.env;
  return removedUrl || hadWindowVar; // OR the locals — never compose with || inline
}

// ─── Pure env functions (exported for testing and cross-module reuse) ─────────

/**
 * Apply ANTHROPIC_BASE_URL=http://127.0.0.1:<port> to settings JSON.
 * Returns new serialized settings string. Does not mutate input.
 * Idempotent — calling twice with the same port produces the same result.
 */
export function applyProxyEnv(settingsJson: string, port: number): string {
  const settings = JSON.parse(settingsJson) as Settings;
  _applyProxyEnvToObject(settings, port);
  return JSON.stringify(settings, null, 2) + '\n';
}

/**
 * Remove ANTHROPIC_BASE_URL from settings JSON, but ONLY when its value exactly
 * matches our relay on `managedPort`.
 *
 * `managedPort` scopes the strip to the port Devflow owns — a user's own
 * localhost gateway on any other port is never touched. Pass `proxy.json.port`
 * (or `DEFAULT_PROXY_PORT` when the file is absent) at every call site.
 *
 * Returns new serialized settings string. Does not mutate input.
 * Cleans up an emptied env object.
 */
export function stripProxyEnv(settingsJson: string, managedPort: number): string {
  const settings = JSON.parse(settingsJson) as Settings;
  _stripProxyEnvFromObject(settings, managedPort);
  return JSON.stringify(settings, null, 2) + '\n';
}

// ─── Pure hook helpers ──────────────────────────────────────────────────────────

/**
 * Add ensure-proxy hooks to BOTH SessionStart and UserPromptSubmit events.
 * Idempotent — skips events that already have the hook.
 * Repairs partial state (one event present, other missing) by adding the missing one.
 * Mutates settings in place. Returns true when any hook was added.
 */
export function addProxyHooks(settings: Settings, devflowDir: string): boolean {
  const command = runHookCommand(devflowDir, PROXY_HOOK_MARKER);
  // Evaluate each event into its own local — never short-circuit.
  const [addedSession, addedPrompt] = PROXY_HOOK_EVENTS.map((event) =>
    ensureHook(settings, event, isProxyHook, { hooks: [{ type: 'command', command, timeout: 15 }] }),
  );
  return addedSession || addedPrompt;
}

/**
 * Remove ensure-proxy hooks from all events.
 * Idempotent — no-op when hooks are not present.
 * Removes single hooks, so the other hooks of a shared matcher group stay in place
 * (D-EXACT-HOOK-OWNER). Cleans empty arrays/objects.
 * Mutates settings in place. Returns true when any hook was removed.
 */
export function removeProxyHooks(settings: Settings): boolean {
  // Evaluate each event into its own local — never short-circuit.
  const [removedSession, removedPrompt] = PROXY_HOOK_EVENTS.map((event) =>
    removeHooks(settings, event, isProxyHook),
  );
  return removedSession || removedPrompt;
}

/**
 * Apply the disable settings-pass: remove proxy hooks AND strip ANTHROPIC_BASE_URL.
 *
 * Both operations always run unconditionally — never short-circuited with ||.
 * A full enabled state (hooks present AND ANTHROPIC_BASE_URL set) requires
 * both calls to be evaluated; short-circuiting left ANTHROPIC_BASE_URL in
 * settings when hooks were present, keeping new sessions pointed at a disabled
 * relay.
 *
 * `managedPort` scopes the URL strip to the port Devflow owns — pass
 * `proxy.json.port` (or `DEFAULT_PROXY_PORT`) at the call site.
 *
 * Mutates settings in place. Returns true when any change was made.
 */
export function applyDisableToSettings(settings: Settings, managedPort: number): boolean {
  const removedHooks = removeProxyHooks(settings);
  const strippedEnv = _stripProxyEnvFromObject(settings, managedPort);
  return removedHooks || strippedEnv;
}

/**
 * Settings teardown for disable and uninstall.
 *
 * D-STRIP-1: the two removals answer to different evidence, so they are gated
 * separately.
 * - Hooks are Devflow's own artifacts — removed unconditionally. Leaving them behind
 *   points later sessions at a hook script that no longer exists, and makes a re-run
 *   of an interrupted uninstall unable to clean up.
 * - The env vars (ANTHROPIC_BASE_URL, CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT)
 *   are stripped only against `managedPort`, which the caller supplies from an existing
 *   `proxy.json` — the one piece of evidence that Devflow ever wrote them. Pass
 *   `undefined` when that file is absent: the values then belong to a gateway Devflow
 *   never managed (a user's own LiteLLM on 4141, say) and must survive untouched.
 *
 * When `managedPort` is defined this delegates to `applyDisableToSettings`, so the
 * both-operations invariant documented there still holds.
 *
 * Mutates settings in place. Returns true when any change was made.
 */
export function applyProxyTeardownToSettings(
  settings: Settings,
  managedPort: number | undefined,
): boolean {
  if (managedPort === undefined) return removeProxyHooks(settings);
  return applyDisableToSettings(settings, managedPort);
}

/**
 * Check whether the ensure-proxy hook is registered on at least one event.
 * Returns true if present on either SessionStart or UserPromptSubmit.
 * Partial state (one event present, other missing) returns true —
 * addProxyHooks will repair it on next enable.
 */
export function hasProxyHooks(input: string | Settings): boolean {
  const settings: Settings = typeof input === 'string' ? JSON.parse(input) as Settings : input;
  return PROXY_HOOK_EVENTS.some((event) => hasHook(settings, event, isProxyHook));
}

// ─── Dependency injection interface for runProxyPreflight ─────────────────────

/**
 * Injectable dependencies for runProxyPreflight.
 * All I/O is behind this interface so every preflight branch is unit-testable.
 */
export interface ProxyPreflightDeps extends RelayIdentityDeps {
  /** Resolve the routing runtime bin path and (when validated) version. */
  resolveProxyBin: () => Promise<Result<{ binPath: string; npxWarning: boolean; version?: string }, string>>;
  /** Read settings.json content; throws on I/O error. */
  readSettingsJson: () => Promise<string>;
  /** For enable only: check that settings can accept the env and hook writes. */
  validateSettingsShape?: (settings: unknown) => boolean;
  /** Called when a non-fatal warning is detected (e.g. ANTHROPIC_API_KEY present). */
  onWarn?: (msg: string) => void;
}

export interface PreflightResult {
  binPath: string;
  npxWarning: boolean;
  version?: string;
  /** True when the port is already hosting our relay — skip spawn, adopt. */
  adopted: boolean;
}

const MALFORMED_ENABLE_SETTINGS = 'settings.json is malformed — fix it before enabling the proxy';

/**
 * Preflight check ④ — settings.json readable and parseable, no foreign
 * ANTHROPIC_BASE_URL, plus the non-fatal ANTHROPIC_API_KEY warning.
 *
 * Extracted so the adopted-relay path and the free-port path run the identical
 * check (D-EFR-5): a healthy relay on the port must not buy an exemption from the
 * foreign-gateway refusal. Keeping it in one function is what stops the two paths
 * from drifting on which sub-checks they apply or which message they return.
 *
 * `swallowSettingsReadError` semantics are preserved by the caller-supplied dep:
 * when that flag is set (init), readSettingsJson() resolves to '{}' on I/O failure
 * instead of rejecting, so the read-failure branch is reachable only from runEnable.
 */
async function checkSettingsEnv(
  deps: ProxyPreflightDeps,
  port: number,
): Promise<Result<undefined, string>> {
  let settingsJson: string;
  try {
    settingsJson = await deps.readSettingsJson();
  } catch {
    return Err('Could not read settings.json — check file permissions');
  }

  let parsedSettings: unknown;
  try {
    parsedSettings = JSON.parse(settingsJson);
  } catch {
    return Err(MALFORMED_ENABLE_SETTINGS);
  }

  if (!isSettingsObject(parsedSettings) || (deps.validateSettingsShape && !deps.validateSettingsShape(parsedSettings))) {
    return Err(MALFORMED_ENABLE_SETTINGS);
  }

  if (readProxyEnvState(settingsJson, port) === 'foreign') {
    return Err(
      'An existing ANTHROPIC_BASE_URL in settings.json points to a different gateway — Devflow will not overwrite it',
    );
  }

  // API key warning (non-fatal)
  const envBlock = parsedSettings.env;
  if (
    typeof envBlock === 'object' &&
    envBlock !== null &&
    !Array.isArray(envBlock) &&
    typeof (envBlock as Record<string, unknown>).ANTHROPIC_API_KEY === 'string'
  ) {
    deps.onWarn?.(
      'ANTHROPIC_API_KEY is set in settings.json — requests will use that key through the local relay',
    );
  }

  return Ok(undefined);
}

/** @D-ENABLE-NO-SIGNIN Resolve the runtime and check the listener and settings without a provider sign-in. */
export async function runProxyPreflight(
  port: number,
  deps: ProxyPreflightDeps,
): Promise<Result<PreflightResult, string>> {
  const bin = await deps.resolveProxyBin();
  if (!bin.ok) return bin;
  const identity = await verifyRelayIdentity(port, deps);
  if (!identity.ok && identity.error === 'foreign') {
    return Err(`port ${port} is in use by another application — pick a different port with \`devflow proxy --enable --port <n>\``);
  }
  if (!identity.ok && identity.error === 'unreadable') {
    return Err(`Cannot verify the listener on port ${port}. Check the port before you retry.`);
  }
  const settings = await checkSettingsEnv(deps, port);
  if (!settings.ok) return settings;
  return Ok({ ...bin.value, adopted: identity.ok });
}

// ─── Production dependency implementations ────────────────────────────────────

async function realTcpConnectable(port: number, timeoutMs: number): Promise<boolean> {
  return (await realProbeTcp(port, timeoutMs)) === 'connected';
}

// ─── Production preflight deps factory ───────────────────────────────────────

/**
 * Options for buildRealPreflightDeps.
 * Captures the deliberate caller-specific difference in readSettingsJson behaviour.
 */
export interface BuildRealPreflightDepsOptions {
  /** Absolute path to ~/.claude/settings.json. */
  settingsPath: string;
  /** Called on non-fatal preflight warnings (e.g. ANTHROPIC_API_KEY present). */
  onWarn?: (msg: string) => void;
  /**
   * When true, readSettingsJson swallows I/O errors and returns '{}' instead of
   * throwing. Set to true for init.ts (which writes settings.json itself and should
   * tolerate an absent file); leave false (default) for runEnable where a read error
   * is surfaced to the user.
   */
  swallowSettingsReadError?: boolean;
}

/**
 * Build the real (production) ProxyPreflightDeps from the given options.
 * Centralises the three private implementations so both runEnable and init.ts
 * can consume them without byte-identical inline copies.
 *
 * Pure configuration factory; I/O implementations factored once.
 */
export function buildRealPreflightDeps(opts: BuildRealPreflightDepsOptions): ProxyPreflightDeps {
  const { settingsPath, onWarn, swallowSettingsReadError = false } = opts;
  return {
    resolveProxyBin,
    probeTcp: realProbeTcp,
    httpGet: realHttpGet,
    readSettingsJson: swallowSettingsReadError
      ? async () => { try { return await readSettingsFile(settingsPath); } catch { return '{}'; } }
      : () => readSettingsFile(settingsPath),
    onWarn,
  };
}

// ─── Injectable spawn-and-wait helper ────────────────────────────────────────

/**
 * Injectable dependencies for spawnRelayAndWaitForPort.
 * All I/O is behind this interface so every relay spawn path is unit-testable.
 */
export interface SpawnAndWaitDeps {
  /** Ask the installed relay to detach. Undefined means it cannot detach. */
  tryDetach?: (binPath: string, port: number, env: Record<string, string>) => Promise<DetachedRelayResult | undefined>;
  /** Open logPath for appending. Returns fd + close function. */
  openLog: (logPath: string) => Promise<{ fd: number; close: () => Promise<void> }>;
  /**
   * Spawn the relay process as a detached background process.
   * The implementation MUST attach `onError` via `proc.on('error', onError)` before
   * returning — this is a required invariant. Returns the spawned process pid.
   */
  spawnProcess: (opts: {
    execPath: string;
    args: string[];
    env: Record<string, string>;
    stdioFd: number;
    /** Called on OS-level spawn failure (EMFILE, ENOMEM, EAGAIN). */
    onError: (err: Error) => void;
  }) => { pid?: number };
  /** Write pid to file. Failures are non-fatal (caller treats as best-effort). */
  writePid: (pidPath: string, pid: number) => Promise<void>;
  /** Sleep ms milliseconds. */
  sleep: (ms: number) => Promise<void>;
  /**
   * Check if a process is alive via signal 0. Returns false when dead.
   * Production: wraps process.kill(pid, 0); never throws.
   */
  isProcessAlive: (pid: number) => boolean;
  /** Attempt a TCP connect to 127.0.0.1:port. True = accepted. */
  tcpConnectable: (port: number, timeoutMs: number) => Promise<boolean>;
}

/** `reason` is the text for proxy.log. The failure message names that file, or gives the reason if the write fails. */
type RelayStartFailure = { ok: false; reason: string };
type DetachedRelayResult = { ok: true; reportedPid?: number } | RelayStartFailure;

/** Only a relay started by Devflow itself can have a spawnedPid. */
export type SpawnRelayResult = { ok: true; spawnedPid?: number } | RelayStartFailure;

/**
 * Spawn the relay (unless adopted) and wait up to 50×100ms for TCP accept.
 *
 * When `adopted` is true, the relay is already running — skip spawn entirely.
 *
 * Returns `{ ok: true }` when the port accepts connections.
 * Returns `{ ok: false }` when:
 *   - relay never accepted after 50 probes (caller should rollback proxy.json)
 *   - relay process died before the port came up
 *   - OS-level spawn error (EMFILE, ENOMEM, EAGAIN) — always handled via the
 *     injected onError callback, never an uncaught exception
 *
 * No process.exit() — returns Result; caller decides error handling.
 */
export async function spawnRelayAndWaitForPort(
  port: number,
  binPath: string,
  configPath: string,
  logPath: string,
  pidPath: string,
  adopted: boolean,
  deps: SpawnAndWaitDeps,
): Promise<SpawnRelayResult> {
  if (adopted) {
    // Port already hosting our relay — skip spawn entirely, proceed to settings pass.
    return { ok: true };
  }

  // Share the allowlisted environment across the version probe and both starts.
  const env = { ...scrubChildEnv(), SUBSWITCH_CONFIG: configPath };
  const detached = await deps.tryDetach?.(binPath, port, env);
  if (detached !== undefined) {
    if (!detached.ok) return detached;
    // The launcher can report a relay that already owns the port. Record its PID only for status.
    if (detached.reportedPid !== undefined) await deps.writePid(pidPath, detached.reportedPid);
    return await deps.tcpConnectable(port, RELAY_SPAWN_PER_PROBE_TIMEOUT_MS)
      ? { ok: true }
      : { ok: false, reason: `launcher exit 0, but port ${port} does not answer` };
  }

  const logHandle = await deps.openLog(logPath);
  let spawnError: Error | undefined;
  const { pid } = deps.spawnProcess({
    execPath: process.execPath,
    args: [binPath, 'serve'],
    env,
    stdioFd: logHandle.fd,
    // Captured here; breaks the wait loop on the next iteration
    onError: (err) => { spawnError = err; },
  });
  // Parent closes its copy; the spawned child retains the fd through the OS
  await logHandle.close();

  if (pid !== undefined) {
    // Non-fatal: best-effort pid record for devflow proxy --status
    await deps.writePid(pidPath, pid);
  }

  // Bounded wait: ≤RELAY_SPAWN_MAX_PROBES×100ms (5s max) for TCP accept
  let portUp = false;
  for (let i = 0; i < RELAY_SPAWN_MAX_PROBES; i++) {
    await deps.sleep(RELAY_SPAWN_PROBE_INTERVAL_MS);

    if (spawnError !== undefined) {
      // OS-level error fired — no point waiting; relay will never start
      break;
    }

    if (pid !== undefined && !deps.isProcessAlive(pid)) {
      // Process died before port came up — check for EADDRINUSE race
      // (another session may have started and already owns the port)
      if (await deps.tcpConnectable(port, RELAY_SPAWN_PER_PROBE_TIMEOUT_MS)) return { ok: true };
      break;
    }

    if (await deps.tcpConnectable(port, RELAY_SPAWN_PER_PROBE_TIMEOUT_MS)) {
      portUp = true;
      break;
    }
  }

  if (!portUp) {
    return { ok: false, reason: spawnError?.message ?? `port ${port} does not answer` };
  }
  return { ok: true, spawnedPid: pid };
}

async function tryDetachedRelayStart(
  binPath: string,
  port: number,
  env: Record<string, string>,
  cwd: string,
): Promise<DetachedRelayResult | undefined> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return undefined;

  const version = await execFileAsync(process.execPath, [binPath, '--version'], {
    env, timeout: RELAY_VERSION_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 2048,
  }).catch(() => undefined);
  const match = version?.stdout.match(/([0-9]+)\.([0-9]+)\.[0-9]+/);
  if (!match || (Number(match[1]) === 0 && Number(match[2]) < 9)) return undefined;

  // The launcher owns the readiness wait and the relay owns its logs.
  return new Promise((resolve) => {
    const proc = cpSpawn(process.execPath, [binPath, 'serve', '--detach', '--port', String(port)], {
      cwd, env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    // Read all of it, so that a full pipe does not stop the launcher.
    proc.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < RELAY_DETACH_OUTPUT_MAX) stderr = (stderr + chunk.toString()).slice(0, RELAY_DETACH_OUTPUT_MAX);
    });
    let stdout: string | undefined = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      if (stdout !== undefined) {
        stdout = stdout.length + chunk.length <= 32 ? stdout + chunk.toString() : undefined;
      }
    });
    const failed = (what: string): RelayStartFailure => {
      const output = stderr.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
      return { ok: false, reason: output === '' ? what : `${what}: ${output}` };
    };
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch { /* best effort */ }
      proc.stdout.destroy();
      proc.stderr.destroy();
      proc.unref();
      resolve(failed(`launcher did not finish in ${RELAY_DETACH_DEADLINE_MS / 1000} s`));
    }, RELAY_DETACH_DEADLINE_MS);
    const finish = (result: DetachedRelayResult): void => {
      clearTimeout(timer);
      resolve(result);
    };
    proc.once('error', error => finish(failed(error.message)));
    proc.once('close', (code, signal) => {
      if (code !== 0) {
        finish(failed(`launcher exit ${code ?? signal}`));
        return;
      }
      const pid = stdout !== undefined && /^[0-9]+\n?$/.test(stdout) ? Number(stdout) : 0;
      finish({ ok: true, reportedPid: pid > 0 && pid <= 0x7fffffff ? pid : undefined });
    });
  });
}

/** @D-RELAY-COLD-SWAP Start the installed relay on the same port with the launcher that enable uses. */
export async function startColdSwapRelay(devflowDir: string, target: Target): Promise<StartResult> {
  const env = { ...scrubChildEnv(), SUBSWITCH_CONFIG: target.configPath };
  const started = await tryDetachedRelayStart(target.binPath, target.port, env, devflowDir);
  if (started === undefined) return { ok: false };
  if (!started.ok) {
    await logProxyDiagnostic(devflowDir, `[relay upgrade] relay start failed: ${started.reason}`);
    return { ok: false };
  }
  return started.reportedPid === undefined ? { ok: true } : { ok: true, pid: started.reportedPid };
}

/** Build the real (production) SpawnAndWaitDeps. Not exported — internal to runEnable. */
function buildRealSpawnAndWaitDeps(devflowDir: string): SpawnAndWaitDeps & { stopSpawnedRelay: () => void } {
  let child: ReturnType<typeof cpSpawn> | undefined;
  return {
    // The child handle cannot signal a reused PID after its process exits.
    // Adopted and launcher-reported relays never supply this handle.
    stopSpawnedRelay: () => {
      const proc = child;
      if (!proc?.kill('SIGTERM')) return;
      const timer = setTimeout(() => proc.kill('SIGKILL'), 2000);
      proc.once('exit', () => clearTimeout(timer));
    },
    tryDetach: (binPath, port, env) => tryDetachedRelayStart(binPath, port, env, devflowDir),
    openLog: async (logPath) => {
      // Rotate only before legacy start, before the relay holds an append fd.
      await rotateProxyLogIfLarge(logPath);
      // openProxyLog: 0700 parent dir + 0600 file creation + best-effort chmod (SEC-2).
      const handle = await openProxyLog(logPath);
      return { fd: handle.fd, close: () => handle.close() };
    },
    spawnProcess: ({ execPath, args, env, stdioFd, onError }) => {
      const proc = cpSpawn(execPath, args, {
        detached: true,
        stdio: ['ignore', stdioFd, stdioFd],
        env,
      });
      child = proc;
      // Attach error handler before unref so OS-level failures are caught
      proc.on('error', onError);
      proc.unref();
      return { pid: proc.pid };
    },
    writePid: async (pidPath, pid) => {
      // Non-fatal: failure is inconvenient (--status loses pid) but not blocking
      try { await fs.writeFile(pidPath, String(pid), 'utf-8'); } catch { /* non-fatal */ }
    },
    sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
    isProcessAlive: (pid) => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    },
    tcpConnectable: realTcpConnectable,
  };
}

// ─── Post-spawn doctor verification ──────────────────────────────────────────

const ENABLE_IDENTITY_BUDGET_MS = 2_000;

type EnableDoctorError = DoctorError | 'user-config' | 'live-changed' | 'bad-version';
type EnableDoctorCheck = Result<DoctorResult, EnableDoctorError>;

export interface PostSpawnDoctorDeps {
  readonly verifyIdentity: typeof verifyRelayIdentity;
  readonly runDoctor: typeof runDoctorJson;
  readonly checkRouting?: (identity: RelayIdentity) => Promise<EnableDoctorCheck>;
  readonly killProcess: (pid: number) => void;
  readonly writeDisabledProxyState: () => Promise<Result<void, string>>;
}

function enableDoctorMessage(error: EnableDoctorError, logPath: string): string {
  if (error === 'busy') return 'A routing check from an earlier run is still running; run the command again after it ends.';
  if (error === 'unknown') return DOCTOR_UNKNOWN_MESSAGE;
  if (error === 'deadline') return `The routing check did not finish. See ${logPath}.`;
  if (error === 'live-changed') return routingConfigWriteMessage(error);
  const failed = `Routing verification failed. See ${logPath}.`;
  return error === 'user-config' ? `${failed}\nThe routing config has an error in user data.` : failed;
}

function withRollbackFailure(message: string, rollback: Result<void, string>): string {
  return rollback.ok ? message : `${message}\n${rollback.error}`;
}

/** @D-ENABLE-IDENTITY-PROOF Prove the listener again even when preflight adopted it. */
export async function runPostSpawnVerification(
  handle: ProxyUpdateLock,
  options: { port: number; binPath: string; configPath: string; logPath: string; spawnedPid: number | undefined },
  deps: PostSpawnDoctorDeps,
): Promise<Result<DoctorResult, string>> {
  const { port, binPath, configPath, logPath, spawnedPid } = options;
  const identity = await deps.verifyIdentity(port, undefined, ENABLE_IDENTITY_BUDGET_MS);
  let message = `Cannot verify the routing listener on port ${port}. See ${logPath}.`;
  if (identity.ok) {
    const doctor = await (deps.checkRouting?.(identity.value) ?? deps.runDoctor(handle, { binPath, configPath, devflowDir: handle.devflowDir }));
    if (doctor.ok && doctor.value.versionOk) return doctor;
    message = enableDoctorMessage(doctor.ok ? 'bad-version' : doctor.error, logPath);
  }
  const rollback = await deps.writeDisabledProxyState();
  if (spawnedPid !== undefined) deps.killProcess(spawnedPid);
  return Err(withRollbackFailure(message, rollback));
}

// ─── Atomic settings passes ───────────────────────────────────────────────────

function isSettingsObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasEnableSettingsShape(value: unknown): value is Record<string, unknown> {
  // JSON arrays do not retain named properties when written back to disk.
  return isSettingsObject(value) &&
    (value.env === undefined || isSettingsObject(value.env)) &&
    (value.hooks === undefined || isSettingsObject(value.hooks));
}

function checkProxyGateway(settings: Settings, port: number): Result<void, string> {
  const env = settings.env;
  if (isSettingsObject(env) && classifyProxyBaseUrl(env.ANTHROPIC_BASE_URL, port) === 'foreign') {
    return Err('An existing ANTHROPIC_BASE_URL in settings.json points to a different gateway — Devflow will not overwrite it');
  }
  return Ok(undefined);
}

async function readEnableSettings(settingsPath: string): Promise<Result<Settings, string>> {
  let content: string;
  try {
    content = await readSettingsFile(settingsPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return Ok({});
    return Err('Could not read settings.json — check file permissions');
  }

  try {
    const parsed: unknown = JSON.parse(content);
    if (hasEnableSettingsShape(parsed)) return Ok(parsed);
  } catch {
    return Err(MALFORMED_ENABLE_SETTINGS);
  }
  return Err(MALFORMED_ENABLE_SETTINGS);
}

async function writeProxySettings(settingsPath: string, settings: Settings): Promise<Result<void, string>> {
  try {
    await writeSettingsFileAtomic(settingsPath, JSON.stringify(settings, null, 2) + '\n');
    return Ok(undefined);
  } catch (err) {
    return Err(`Could not write settings.json: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Perform the single atomic settings.json pass for enable:
 * strip old hooks + env, then apply new hooks + env in one write.
 *
 * Returns Ok(undefined) on success, Err(reason) on hard failure.
 */
async function applyEnableSettingsPass(
  handle: ProxyUpdateLock,
  settingsPath: string,
  devflowDir: string,
  port: number,
): Promise<Result<void, string>> {
  const settings = await readEnableSettings(settingsPath);
  if (!settings.ok) return settings;
  const gateway = checkProxyGateway(settings.value, port);
  if (!gateway.ok) return gateway;

  try {
    removeProxyHooks(settings.value);
    _stripProxyEnvFromObject(settings.value, port);
    addProxyHooks(settings.value, devflowDir);
    _applyProxyEnvToObject(settings.value, port);
  } catch {
    return Err(MALFORMED_ENABLE_SETTINGS);
  }
  if (!handle.stillHeld()) return Err(routingConfigWriteMessage('lock-lost'));
  return writeProxySettings(settingsPath, settings.value);
}

// ─── Shared status/disable helpers ───────────────────────────────────────────

/**
 * Injectable dependencies for terminateRelay.
 * Separates the platform I/O (lsof) from the decision logic so tests can
 * exercise every branch without requiring a real lsof binary.
 */
export interface TerminateRelayDeps {
  /**
   * Return the PID of the process listening on the given TCP port, or null
   * when the platform is unsupported, lsof is absent, or the result is
   * ambiguous. Caller treats null as "identity cannot be confirmed".
   */
  resolveListeningPid: (port: number) => Promise<number | null>;
}

/** Relay process state from the TCP probe and health check. */
type ProcessState = 'down' | 'running-ours' | 'port-squatted' | 'unreadable';

/**
 * Stop the recorded relay on disable only, after the shared ownership proof.
 * Remove the PID file after the process stops. Remove a stale spawn lock if possible.
 */
export async function terminateRelay(
  pidPath: string,
  spawnLockPath: string,
  port: number,
  deps: TerminateRelayDeps = { resolveListeningPid: realResolveListeningPid },
): Promise<'killed' | 'not-running' | 'identity-unconfirmed' | 'kill-failed'> {
  const ownership = await proveOwnedRelay(pidPath, port, deps.resolveListeningPid);
  if (!ownership.ok) {
    if (ownership.error === 'identity-unconfirmed') return 'identity-unconfirmed';
    if (ownership.error === 'dead-pid') {
      try { await fs.unlink(pidPath); } catch { /* best-effort */ }
    }
    return 'not-running';
  }
  const { pid } = ownership.value;

  // Bounded poll helper: check if PID is alive every 250 ms, up to maxChecks iterations.
  // Returns true when the process is gone within the polling window.
  const pollDead = async (maxChecks: number): Promise<boolean> => {
    for (let i = 0; i < maxChecks; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
      try { process.kill(pid, 0); } catch { return true; }
    }
    return false;
  };

  // Step 4: SIGTERM → bounded 2 s wait (8 × 250 ms)
  try { process.kill(pid, 'SIGTERM'); } catch { /* already exited — race */ }
  const deadAfterTerm = await pollDead(8);

  if (!deadAfterTerm) {
    // Step 5: SIGKILL → bounded 2 s wait (8 × 250 ms)
    try { process.kill(pid, 'SIGKILL'); } catch { /* already exited — race */ }
    const deadAfterKill = await pollDead(8);
    if (!deadAfterKill) {
      return 'kill-failed';
    }
  }

  // Step 6: remove pid file
  try { await fs.unlink(pidPath); } catch { /* best-effort */ }

  // Step 7: best-effort rmdir of spawn lock when stale
  try { await fs.rmdir(spawnLockPath); } catch { /* held by another session or absent — ignore */ }

  return 'killed';
}

async function unownedRelayNotice(port: number, recordedPid: number, identity: RelayProbe): Promise<string | null> {
  if (!identity.ok) return null;
  const listenerPid = await realResolveListeningPid(port);
  // Health can show a different relay, but only the socket lookup supplies the PID for display.
  if ((listenerPid ?? identity.value.pid ?? recordedPid) === recordedPid) return null;
  const pidLabel = listenerPid === null ? '' : ` (pid ${listenerPid})`;
  return `A relay still answers on port ${port}${pidLabel}. Devflow did not start it.`;
}

/** A relay that answers on the port while Devflow has no PID record. startedPid is set when Devflow can restore the record. */
type UnrecordedRelay = { readonly pid: number | null; readonly startedPid: number | null };

async function readUnrecordedRelay(devflowDir: string, port: number, identity: RelayProbe): Promise<UnrecordedRelay | undefined> {
  const pidPath = path.join(devflowDir, 'proxy.pid');
  if (!identity.ok || await readPidFile(pidPath) !== null) return undefined;
  // The repair never replaces a file, so an unreadable record stays.
  const startedPid = readOwnFileSync(pidPath, RELAY_PID_POLICY).kind === 'absent' ? await findStartedRelay(devflowDir, port) : null;
  return { pid: startedPid ?? await realResolveListeningPid(port), startedPid };
}

const findListenerStep = (port: number): string => `Find its PID with: lsof -nP -iTCP:${port} -sTCP:LISTEN`;

/** Without proof, Devflow must not signal this relay, so the text gives the user the step. */
function unrecordedRelayNotice(port: number, { pid, startedPid }: UnrecordedRelay, retry: '--enable' | '--disable', restart: boolean): string {
  const relay = `A relay answers on port ${port}${pid === null ? '' : ` (pid ${pid})`}.`;
  if (startedPid !== null) return `${relay} Devflow could not save its PID record. Run devflow proxy ${retry} again. ` +
    `If this text comes back, stop the relay: kill ${startedPid}. Open replies through this relay end then.`;
  const stop = pid === null ? `${findListenerStep(port)}. Then stop it with: kill <pid>` : `To stop it: kill ${pid}`;
  return `${relay} Devflow has no PID record for it and cannot confirm that Devflow started it. ` +
    `Devflow does not update or stop this relay. ${stop}. Open replies through this relay end then.` +
    (restart ? ' After that, start the installed relay: devflow proxy --enable' : '');
}

/** Resolve process state from the TCP and health probe, even when routing is off. */
function resolveProcessState(identity: RelayProbe): ProcessState {
  if (identity.ok) return 'running-ours';
  if (identity.error === 'absent') return 'down';
  return identity.error === 'foreign' ? 'port-squatted' : 'unreadable';
}


/**
 * Pure: compute the process log line from resolved state.
 * Returns null when no line should be emitted (dead pid + non-down processState).
 */
function formatProcessLine(
  processState: ProcessState,
  pidAlive: boolean,
  pidFromFile: number | null,
  port: number,
): { level: 'info' | 'warn'; msg: string } | null {
  if (processState === 'unreadable') return { level: 'warn', msg: `Process: cannot verify the listener on port ${port}` };
  if (pidFromFile !== null) {
    if (pidAlive) {
      if (processState === 'running-ours') {
        return {
          level: 'info',
          msg: `Process: ${color.green('running')} (pid ${pidFromFile}) — stop manually with: kill ${pidFromFile}`,
        };
      } else if (processState === 'port-squatted') {
        return {
          level: 'warn',
          msg: `Process: ${color.yellow('port squatted by another app')} (pid ${pidFromFile} alive but port ${port} is not our relay)`,
        };
      } else {
        return {
          level: 'info',
          msg: `Process: ${color.yellow('pid alive but port not responding')} (pid ${pidFromFile})`,
        };
      }
    }
    // Pid dead
    if (processState === 'down') {
      return {
        level: 'info',
        msg: `Process: ${color.dim('down')} (last pid ${pidFromFile}, no longer running)`,
      };
    }
    return null; // pid dead but port squatted/running — unusual, no line
  }
  // No pid file
  if (processState === 'running-ours') {
    return { level: 'info', msg: `Process: ${color.green('running')} (no pid file)` };
  } else if (processState === 'port-squatted') {
    return {
      level: 'warn',
      msg: `Process: ${color.yellow('port squatted')} — port ${port} is in use by another application`,
    };
  } else {
    return { level: 'info', msg: `Process: ${color.dim('down')}` };
  }
}

// ─── Status formatters ────────────────────────────────────────────────────────

/** The log that the relay itself writes. The relay picks this path; no setting moves it. */
function relayLogPath(port: number): string {
  return path.join(getHomeDirectory(), '.cache', 'subswitch', 'relay', String(port), 'relay.log');
}

/**
 * Pure formatter for the external models status line shown by `devflow proxy --status`.
 *
 * Extracted to enable isolated testing without clack I/O. (AC-F6)
 */
export function formatExternalModelsLine(
  catalog: ExternalModelCatalog,
  logPath: string,
  enabled: ReadonlySet<RoutingProviderId>,
): string {
  if (!catalog.known) return `External models: ${color.dim('unavailable')} — see ${logPath}`;

  const names = buildModelChoices(catalog).filter(choice => enabled.has(choice.provider)).map(choice => choice.modelLine);
  return `External models: ${color.cyan(names.join(', '))}`;
}

/**
 * Resolve the effective port for enable.
 *
 * When portOption is undefined (--port flag not provided by the user), falls back to
 * priorPort from proxy.json. This is the remembered-port path: a user who enabled on
 * port 5000, disabled, then re-enables without --port correctly reuses 5000.
 *
 * @param portOption  Commander --port value; undefined when flag not provided
 * @param priorPort   Last-used port from proxy.json (or DEFAULT_PROXY_PORT)
 */
export function resolvePort(
  portOption: string | undefined,
  priorPort: number,
): Result<number, string> {
  if (portOption === undefined) return Ok(priorPort);
  const parsed = parseInt(portOption, 10);
  if (isNaN(parsed) || parsed < 1 || parsed > 65535) {
    return Err(`Invalid port: ${portOption}`);
  }
  return Ok(parsed);
}

// ─── Command ──────────────────────────────────────────────────────────────────

interface ProxyOptions {
  enable?: boolean;
  disable?: boolean;
  status?: boolean;
  refreshState?: boolean;
  provider?: string;
  on?: boolean;
  off?: boolean;
  auto?: boolean;
  ifStale?: boolean;
  backgroundRefresh?: boolean;
  swapRelay?: boolean;
  claudeConfigDir?: string;
  port?: string;
}

export const proxyCommand = new Command('proxy')
  .description('Enable or disable external model routing (GPT models via your OpenAI/Codex subscription; not available on Windows)')
  .option('--enable', 'Enable external model routing via the Devflow proxy')
  .option('--disable', 'Disable external model routing')
  .option('--status', 'Show proxy status')
  .option('--refresh-state', 'Refresh the provider sign-in states')
  .option('--provider <id>', 'Show or change a provider mode')
  .option('--on', 'Turn the selected provider on')
  .option('--off', 'Turn the selected provider off')
  .option('--auto', 'Use the default mode for the selected provider')
  .addOption(new Option('--if-stale').hideHelp())
  .addOption(new Option('--background-refresh').hideHelp())
  .addOption(new Option('--swap-relay').hideHelp())
  .addOption(new Option('--claude-config-dir <dir>').hideHelp())
  .option('--port <n>', 'Port for the local relay (default: remembered or 4141)')
  .action(async (options: ProxyOptions) => {
    const modes = (['on', 'off', 'auto'] as const).filter(mode => options[mode]);
    if (options.provider !== undefined) {
      const id = options.provider;
      if (!isRoutingProviderId(id) || (id !== 'codex' && !isOptInProviderId(id)) || modes.length > 1 || options.enable ||
          options.disable || options.status || options.refreshState || options.ifStale || options.backgroundRefresh || options.swapRelay ||
          options.claudeConfigDir !== undefined || options.port !== undefined) {
        p.log.error(id === 'cursor' ? CURSOR_ROUTE_GONE : 'Use --provider with a supported provider and at most one of --on, --off, or --auto.');
        process.exitCode = 1;
        return;
      }
      await runProvider(id, modes[0]);
      return;
    }
    if (modes.length > 0) {
      p.log.error('Use --on, --off, or --auto with --provider.');
      process.exitCode = 1;
      return;
    }
    if (((options.ifStale || options.backgroundRefresh || options.swapRelay) && !options.refreshState) ||
        (options.swapRelay && !options.backgroundRefresh) ||
        (options.claudeConfigDir !== undefined && (!options.refreshState || !isClaudeConfigPath(options.claudeConfigDir))) ||
        (options.refreshState && (options.enable || options.disable || options.status || options.port !== undefined))) {
      p.log.error('Use --refresh-state on its own or with --if-stale.');
      process.exitCode = 1;
      return;
    }
    if (options.refreshState) {
      const devflowDir = getDevFlowDirectory();
      /**
       * @D-RELAY-COLD-SWAP Only a launch that asks for the swap waits for an idle relay. The wait holds no lock.
       * The swap itself runs in the slot of the handover, so the provider refresh that follows sees the new relay.
       */
      const swapDeps = options.swapRelay ? realColdSwapDeps(target => startColdSwapRelay(devflowDir, target)) : undefined;
      const claim = swapDeps === undefined ? undefined : await waitForIdleRelay(devflowDir, swapDeps);
      let swapRan = false;
      const result = await refreshProviderState(devflowDir, {
        ifStale: options.ifStale,
        claudeDir: getInstallTarget(options.claudeConfigDir).claudeDir,
        // A claim cost a full idle wait. It must not lose its slot to a refresh that holds the lock for a moment.
        ...(claim === undefined ? {} : { lockWait: proxySwapWaitOptions() }),
        ...(options.backgroundRefresh ? {
          beforeRefresh: async (handle: ProxyUpdateLock) => {
            // Both updates below need the PID record as a part of their proof.
            const state = await readProxyState(devflowDir);
            if (state.ok) await restoreRelayPidRecord(handle, state.value.port);
            if (claim === undefined || swapDeps === undefined) return runRelayUpgradeLocked(handle);
            swapRan = true;
            return runColdSwapLocked(handle, claim, swapDeps);
          },
        } : {}),
      });
      if (claim !== undefined && swapDeps !== undefined && !swapRan) await releaseColdSwapClaim(devflowDir, claim, swapDeps);
      if (options.backgroundRefresh) return;
      if (result === 'disabled') p.log.info('External model routing is off.');
      else if (!options.ifStale && result === 'ok') p.log.info('Provider sign-in states are current.');
      else if (!options.ifStale && result === 'pending') p.log.info('Provider check: pending.');
      else if (!options.ifStale && result === 'unknown') p.log.info(DOCTOR_UNKNOWN_MESSAGE);
      return;
    }
    // No flag → show status
    const hasFlag = options.enable || options.disable || options.status;
    if (!hasFlag) {
      await runStatus();
      return;
    }

    if (options.status) {
      await runStatus();
      return;
    }

    if (options.enable) {
      await runEnable(options.port);
      return;
    }

    if (options.disable) {
      await runDisable();
      return;
    }
  });

// ─── Status ───────────────────────────────────────────────────────────────────

async function runStatus(): Promise<void> {
  const devflowDir = getDevFlowDirectory();
  const claudeDir = getClaudeDirectory();
  const settingsPath = path.join(claudeDir, 'settings.json');
  const logPath = path.join(devflowDir, 'logs', 'proxy.log');
  const pidPath = path.join(devflowDir, 'proxy.pid');

  p.intro(color.bgBlue(color.white(' Devflow Proxy Status ')));
  const limit = limitHere('routing');
  if (limit !== null) p.log.info(limit);

  // Feature state: manifest + proxy.json
  const manifest = await readGateManifest(devflowDir);
  const { record, manifestProxy } = codeModeManifestSignals(manifest);
  const proxyStateResult = await readProxyState(devflowDir);
  const proxyState = proxyStateResult.ok ? proxyStateResult.value : null;

  const manifestEnabled = manifest.kind === 'object' && manifestProxy;
  const stateEnabled = proxyState?.enabled ?? false;

  const featureEnabled = manifestEnabled && stateEnabled;
  if (limit === null) {
    if (manifestEnabled !== stateEnabled) {
      p.log.warn(
        `Feature state drift: manifest says ${manifestEnabled ? color.green('enabled') : color.dim('disabled')}, ` +
        `proxy.json says ${stateEnabled ? color.green('enabled') : color.dim('disabled')} — run devflow proxy --enable or --disable to repair`,
      );
    }
    p.log.info(
      `Feature: ${featureEnabled ? color.green('enabled') : color.dim('disabled')}` +
      (proxyState?.port ? ` (port ${proxyState.port})` : ''),
    );
  }

  // Process state — always probe regardless of featureEnabled so that the
  // divergence case (feature disabled but relay still running) is visible.
  const port = proxyState?.port ?? DEFAULT_PROXY_PORT;
  const rules = readRoutingRules(devflowDir);
  const identity = await verifyRelayIdentity(port);
  const processState = resolveProcessState(identity);

  const pidFromFile = await readPidFile(pidPath);
  const unownedNotice = pidFromFile === null ? null : await unownedRelayNotice(port, pidFromFile, identity);
  const unrecorded = await readUnrecordedRelay(devflowDir, port, identity);
  if (unownedNotice !== null) {
    p.log.warn(`Process: ${unownedNotice}`);
  } else if (unrecorded?.startedPid === null) {
    p.log.warn(`Process: ${unrecordedRelayNotice(port, unrecorded, '--enable', stateEnabled && limit === null)}`);
  } else if (unrecorded !== undefined && stateEnabled) {
    p.log.warn(`Process: ${color.green('running')} (pid ${unrecorded.startedPid}). Its PID record is missing.` +
      (limit === null ? ' To restore the record: devflow proxy --enable' : ''));
  } else {
    if (!stateEnabled && processState === 'running-ours') {
      p.log.warn(
        `Relay is still running on port ${port} even though external model routing is disabled. ` +
        `Live Claude Code sessions whose env captured the relay URL continue routing through it. ` +
        `Run ${color.cyan('devflow proxy --disable')} again to stop the relay, ` +
        `or restart Claude Code to clear the routed session.`,
      );
    }
    let pidAlive = false;
    if (pidFromFile !== null) {
      try { process.kill(pidFromFile, 0); pidAlive = true; } catch { /* dead */ }
    }
    const processLine = formatProcessLine(processState, pidAlive, pidFromFile, port);
    if (processLine !== null) p.log[processLine.level](processLine.msg);
  }
  reportRelayUpgrade(devflowDir, identity, limit === null && unrecorded?.startedPid !== null);

  // Env state
  const env = await readSettingsEnv(settingsPath);
  const envState = classifyProxyBaseUrl(env?.ANTHROPIC_BASE_URL, port);
  const envStateLabels: Record<typeof envState, string> = {
    'ours': color.green('set (our relay)'),
    'ours-other-port': color.yellow('set (our relay, different port)'),
    'foreign': color.red('set (foreign gateway — Devflow will not overwrite)'),
    'absent': color.dim('not set'),
  };
  p.log.info(`ANTHROPIC_BASE_URL: ${envStateLabels[envState]}`);

  for (const line of codeModeBlockers({
    codeModeOn: isCodeModeOn(record, env),
    proxyOn: isProxyOn({ proxyJsonOn: !proxyStateResult.ok || stateEnabled, manifestProxy, urlState: envState }),
    trafficOn: isTrafficOn(record, env),
  })) p.log.warn(line);

  // Cache-only: status never runs discovery or a sign-in check.
  const relayVersion = identity.ok ? identity.value.version : undefined;
  const catalog = getExternalModelsCached(modelCacheDir(devflowDir), relayVersion ?? undefined, { displayFallback: true });
  const view = await readProviderView(devflowDir);
  const rows = await withLiveRoutes(devflowDir, view.providers, identity, stateEnabled, limit === null);
  const mappingResult = await readAgentMapping(devflowDir);
  if (mappingResult.ok) {
    const count = countExternalMappedAgents(mappingResult.value, (_, provider) =>
      provider !== null && view.authorized.has(provider), catalog, relayVersion);
    if (count > 0) {
      p.log.info(`External-mapped agents: ${color.cyan(String(count))}`);
    } else {
      p.log.info('External-mapped agents: none' + (limit === null ? ' — use devflow agents to configure' : ''));
    }
  }

  const choices = buildModelChoices(catalog, 'routable');
  const count = mappingResult.ok ? Object.values(agentOnlyMapping(mappingResult.value))
    .filter(entry => entry.fallback !== undefined && providerOfEntry(catalog, entry, relayVersion).kind === 'claude' &&
      fallbackTargetsAuthorized(entry.fallback, choices, view.authorized)).length : 0;
  const health = identity.ok && identity.value.relayClass === 'capable' ? identity.value.health : undefined;
  reportFallbackStatus(count, describeRoutingRules(rules.ok ? rules.value : undefined, view.configured, health, view.authorized), view.ruleRepairRejected);
  p.log.info(formatExternalModelsLine(catalog, logPath, view.usable));
  if (view.checkPending) p.log.info('Provider check: pending.');
  for (const id of Object.keys(ROUTING_PROVIDERS).filter(isRoutingProviderId)) {
    const row = rows[id];
    if (!showsProviderLine(id, view.configured.has(id), row)) continue;
    const { activation, label } = ROUTING_PROVIDERS[id];
    let provisioned = view.configured.has(id) ? 'yes' : 'no';
    if (activation === 'always') provisioned = 'not required';
    const authorized = view.authorized.has(id);
    const on = row.active && authorized;
    p.log.info(`${label}: routing ${on || row.relayOn ? 'on' : 'off'}, ${formatProviderMode(row)}, provisioned ${provisioned}, authorized ${authorized ? 'yes' : 'no'}, ${formatProviderSignIn(id, row)}`);
    if (featureEnabled && id === 'codex' && on) {
      p.log.info('Requests that use a Codex model or fallback send pictures to OpenAI.');
    }
    if (limit !== null && row.relayOn) p.log.warn(stillOnInRelayLine(id, row.relayOn));
  }
  if (limit === null) {
    const setupLines = providerSetupLines(view.configured, rows);
    if (setupLines.length > 0) p.log.info(setupLines.join('\n'));
  }
  if (view.fallbackRuleWarning !== undefined) p.log.warn(view.fallbackRuleWarning);

  p.log.info(`Proxy log: ${color.dim(logPath)}\n  How Devflow runs the relay: checks, starts and updates, and errors of sign-in and model checks.`);
  p.log.info(`Relay log: ${color.dim(relayLogPath(port))}\n  What the relay does: at log level info, one line for each request with its model, route, status and time.`);

  if (limit !== null && (manifestEnabled || stateEnabled || processState === 'running-ours' ||
      envState === 'ours' || envState === 'ours-other-port')) {
    p.note(
      `${color.cyan('devflow proxy --disable')}  Clear saved routing settings\n` +
      `${color.cyan('devflow proxy --status')}   Refresh status`,
      'Management',
    );
  } else if (featureEnabled && processState === 'running-ours') {
    p.note(
      `${color.cyan('devflow proxy --disable')}  Disable external model routing\n` +
      `${color.cyan('devflow proxy --status')}   Refresh status`,
      'Management',
    );
  } else if (limit === null) {
    p.note(
      `${color.cyan('devflow proxy --enable')}   Enable external model routing\n` +
      `${color.cyan('devflow proxy --status')}   Refresh status`,
      'Management',
    );
  }
}

/**
 * @D-RELAY-COLD-SWAP Show the state of the automatic relay update. A failure also gives the manual restart,
 * but only if disable can stop the relay.
 */
function reportRelayUpgrade(devflowDir: string, identity: RelayProbe, disableStopsRelay: boolean): void {
  const recorded = recordedRelayUpgrade(devflowDir, identity);
  if (recorded?.kind === 'failed') {
    p.log.warn(relayFailedReason(recorded.reason));
    if (disableStopsRelay) p.log.warn(OLD_RELAY_NOTICE);
  } else if (recorded?.kind === 'waiting') {
    p.log.info(RELAY_WAIT_NOTICE);
  }
}

/** D-FALLBACK-STATUS: Keep the original status output when no fallback or routing rule exists. */
function reportFallbackStatus(agents: number, rules: ReturnType<typeof describeRoutingRules>, repairRejected = false): void {
  const count = (total: number, noun: string) => `${total} ${noun}${total === 1 ? '' : 's'}`;
  if (agents + rules.managed + rules.user > 0) {
    p.log.info(`Fallbacks: ${count(agents, 'agent')}, ${count(rules.managed, 'Devflow rule')}, ${count(rules.user, 'user rule')}.`);
  }
  if (rules.mainSession.length > 0) p.log.info(`Main-session routing rules: ${rules.mainSession.join(', ')}.`);
  if (rules.managed > 0) p.log.info(`Devflow fallback rules: ${rules.state}.`);
  if (repairRejected && rules.hasRules) {
    p.log.warn('The last check rejected the config with Devflow rules retired. Check your routing settings.');
  }
  for (const warning of rules.warnings) p.log.warn(warning);
}

function formatProviderMode(row: ProviderViewRow): string {
  return `mode ${row.mode} (${row.source})`;
}

function formatProviderSignIn(id: RoutingProviderId, row: ProviderViewRow): string {
  const { noun, held, missing } = ACCESS_WORDS[ROUTING_PROVIDERS[id].access];
  if (row.evidence.ageMs === null) return `${noun} status unavailable`;
  const age = Math.floor(row.evidence.ageMs / 1000);
  const words = { installed: INSTALLED_LABEL, signed_in: held, signed_out: missing,
    expired: 'expired', unknown: 'unknown', not_checked: 'not checked' } as const;
  return `${words[row.evidence.state]} (${age}s ago${row.evidence.kind === 'nodata' ? ', stale' : ''})`;
}

// ─── Provider overrides ───────────────────────────────────────────────────────

/** A failed off leaves the provider on in the relay, so each surface says so. */
export function stillOnMessage(id: OptInProviderId | 'codex', error: string): string {
  return `${ROUTING_PROVIDERS[id].label} is still on. Devflow could not write the routing config (${error}).`;
}

type OverrideProvider = OptInProviderId | 'codex';
type OverrideMode = 'on' | 'off' | 'auto';

function proxyUpdateError(message: string): void {
  p.log.error(message);
  process.exitCode = 1;
}

/**
 * The state that a refused off leaves. Codex has no off. With no off key, the relay keeps a `write` provider on, and a
 * running relay that says on wins over the key. Each other provider is on while its block is.
 */
async function presentState(devflowDir: string, id: OverrideProvider, port: number): Promise<string> {
  const { label, offKey } = ROUTING_PROVIDERS[id];
  const { enabled, turnedOff } = await readRoutingProviders(devflowDir);
  let on = id === 'codex' || (offKey === 'write' ? !turnedOff.has(id) : enabled.has(id));
  if (!on && offKey === 'write') {
    const listener = await verifyRelayIdentity(port);
    on = listener.ok && liveRouteState(listener.value.health, id) === 'on';
  }
  return `${label} is still ${on ? 'on' : 'off'}.`;
}

/** @D-PROVIDER-OVERRIDE Save the chosen mode before any routing or agent effect. */
async function runProvider(id: OverrideProvider, mode: OverrideMode | undefined): Promise<void> {
  const limit = limitHere('routing');
  if (limit !== null) {
    if (mode !== undefined) return proxyUpdateError(limit);
    p.log.info(limit);
  }
  const devflowDir = getDevFlowDirectory();
  const { claudeDir } = getInstallTarget();
  const { label, offKey, step } = ROUTING_PROVIDERS[id];
  if (mode === undefined) {
    const view = await readProviderView(devflowDir);
    let row = view.providers[id];
    if (row.mode === 'off' && offKey === 'write') {
      const proxy = await readProxyState(devflowDir);
      if (proxy.ok) {
        const listener = await verifyRelayIdentity(proxy.value.port);
        row = (await withLiveRoutes(devflowDir, view.providers, listener, proxy.value.enabled, limit === null))[id];
      }
    }
    p.log.info(`${label}: ${formatProviderMode(row)}, ${formatProviderSignIn(id, row)}`);
    if (row.relayOn) p.log.warn(stillOnInRelayLine(id, row.relayOn));
    // D-PROVIDER-PROOF: A program proves no sign-in, so the step is only what to do after a failed request.
    else if (limit === null && step !== null && row.mode !== 'off' && row.evidence.ageMs !== null && row.evidence.state === 'installed') {
      p.log.info(`If a request fails: ${step}`);
    }
    return;
  }
  if (mode !== 'off' && !(await checkEnableCodeMode(getClaudeDirectory(), devflowDir))) return;
  await runProxyUpdate(async handle => {
    const proxy = await readProxyState(devflowDir);
    if (!proxy.ok) return proxyUpdateError(proxy.error);
    // D-FALLBACK-USER-RULES: Refuse an off that conflicts with a user rule before the mode write.
    const offBase = mode === 'off' ? readRoutingBase(devflowDir) : undefined;
    if (offBase !== undefined) {
      const conflict = await followedUserRuleConflict(devflowDir, id);
      if (conflict !== undefined && offKey === 'none') return proxyUpdateError(conflict);
      if (conflict !== undefined) return proxyUpdateError(`${conflict} ${await presentState(devflowDir, id, proxy.value.port)}`);
    }
    // A refused off says which state it leaves.
    const refuse = async (reason: string) => proxyUpdateError(mode === 'off'
      ? `${reason} ${await presentState(devflowDir, id, proxy.value.port)}` : reason);
    const settings = path.join(devflowDir, OVERRIDE_FILE);
    const override = readOverride(devflowDir);
    if (override.kind === 'unreadable') {
      return refuse(`Cannot read the saved provider settings in ${settings} (${override.reason}). No change was made.`);
    }
    const next: { -readonly [K in keyof OverrideMap]: OverrideMap[K] } = { ...(override.kind === 'valid' ? override.map : {}) };
    if (mode === 'auto') delete next[id];
    else next[id] = mode;
    const saved = await writeOverride(handle, next);
    if (!saved.ok) return refuse(`Cannot save the provider settings in ${settings} (${saved.error}). No change was made.`);
    // D-PROVIDER-OFF-KEY: A relay can run with the proxy disabled, so this config write does not wait for enable.
    const proxyOn = proxy.value.enabled;
    const writesNow = proxyOn || (offKey !== 'none' && readRoutingBase(devflowDir).kind !== 'absent');
    const deferred = !proxyOn && !(writesNow && mode === 'off');
    // D-PROVIDER-OFF-KEY: An off never creates the config. A relay keeps its last config while the file is absent.
    const noConfig = offBase?.kind === 'absent';
    let applies = '';
    if (deferred) applies = '; applies when the proxy is enabled';
    else if (noConfig) applies = '; applies at the next devflow proxy --enable';
    p.log.info(`${label}: saved mode ${mode}${applies}.`);
    const off = { port: proxy.value.port, proxyOn, refused: false, changes: {} };
    if (!writesNow) {
      // With no config to write, a relay that still runs keeps its last one.
      if (mode === 'off' && offKey === 'write') await reportOff(devflowDir, id, off);
      return;
    }

    const block = isOptInProviderId(id) ? id : undefined;
    // D-FALLBACK-PROVIDER-OFF: Codex has no block, but its named fallbacks still need retirement.
    let retiredRules: number | undefined;
    const removed = offBase === undefined || noConfig ? 'unchanged'
      : await removeProviderBlock(handle, id, undefined, offBase, count => { retiredRules = count; });
    let turnedOn = false;
    if (mode !== 'off' && block !== undefined && offKey !== 'none') {
      const restored = await applyExplicitBlockChange(handle, { turnOn: block }, readRoutingBase(devflowDir));
      if (restored.ok) turnedOn = restored.value.kind === 'switched';
      else await reportStillOff(devflowDir, block, restored.error);
    }
    const blocks = (changed: boolean) => changed && block !== undefined ? [block] : [];
    const changes = { removed: blocks(removed === 'removed'), off: blocks(removed === 'switched'), on: blocks(turnedOn) };
    // A failed write has said that the provider is still on.
    const proves = mode === 'off' && removed !== 'failed';
    if (!proxyOn) {
      if (!proves) return reportBlockEffects(devflowDir, proxy.value.port, changes, { proxyOn });
      // No refresh runs with the proxy disabled, so ask about the config here.
      const refused = await relayRefusesConfig(handle);
      return reportOff(devflowDir, id, { ...off, refused, changes, retiredRules });
    }
    let configRefused = false;
    let effects: ProviderRefreshEffects | undefined;
    let restartRequired = false;
    const refreshed = await refreshLocked(handle, {
      claudeDir, context: 'explicit', explicitOff: mode === 'off' ? id : undefined, explicitOn: mode === 'on',
      onRestartRequired: () => { restartRequired = mode === 'on'; },
      onConfigRefused: () => { configRefused = true; },
      stageChange: block === undefined ? undefined : (lock, change, base) => change.addBlocks.includes(block)
        ? applyExplicitBlockChange(lock, { add: block }, base, change) : writeRoutingConfigHot(lock, change, base),
      onEffects: result => { effects = result; },
    });
    if (refreshed === 'failed') proxyUpdateError('Cannot update the provider sign-in states.');
    if (refreshed === 'unknown') p.log.warn(DOCTOR_UNKNOWN_MESSAGE);
    if (effects?.agentApplyFailed) proxyUpdateError('Cannot reapply the saved agent mapping.');
    reportLocalFallback(effects?.fellBack ?? 0);
    reportUnprovedAgents(label, effects?.unprovedAgents ?? []);
    if (proves) return reportOff(devflowDir, id, { ...off, refused: configRefused, changes, retiredRules });
    await reportBlockEffects(devflowDir, proxy.value.port, { ...changes, added: effects?.added }, { restartRequired });
  });
}

/** @D-PROVIDER-OFF-PROOF A relay that reports a provider as on wins over each file that says off. */
async function withLiveRoutes(
  devflowDir: string, rows: ProviderView['providers'], listener: RelayProbe, proxyOn: boolean, routingSupported: boolean,
): Promise<ProviderView['providers']> {
  const health = listener.ok ? listener.value.health : undefined;
  const on = Object.keys(rows).filter(isRoutingProviderId)
    .filter(id => rows[id].mode === 'off' && liveRouteState(health, id) === 'on');
  if (on.length === 0) return rows;
  const config = path.join(devflowDir, 'proxy-routing.json');
  const absent = readRoutingBase(devflowDir).kind === 'absent';
  const { turnedOff } = await readRoutingProviders(devflowDir);
  const relayOn = (id: RoutingProviderId): RelayOn => {
    if (absent) {
      return { advice: `The relay keeps its last config, because ${config} does not exist. ` +
        `Run devflow proxy ${proxyOn && routingSupported ? '--enable' : '--disable'}.` };
    }
    if (!routingSupported) return { advice: 'Run devflow proxy --disable to clear saved routing settings.' };
    if (!turnedOff.has(id)) return true;
    return { advice: `The relay did not take ${config}. Repair that file, then run devflow proxy --provider ${id} --off again.` };
  };
  return { ...rows, ...Object.fromEntries(on.map(id => [id, { ...rows[id], relayOn: relayOn(id) }])) };
}

const LIVE_ROUTE_CHECKS = 8;
const LIVE_ROUTE_INTERVAL_MS = 400;
const LIVE_ROUTE_DEADLINE_MS = 3_200;

/** The relay reads a changed config on a request, at most one time each second, so a few health reads give its answer. */
async function readLiveRoute(port: number, id: string): Promise<{ listener: RelayProbe; state: LiveRouteState | undefined }> {
  const deadline = performance.now() + LIVE_ROUTE_DEADLINE_MS;
  let listener = await verifyRelayIdentity(port);
  let state = listener.ok ? liveRouteState(listener.value.health, id) : undefined;
  for (let check = 1; check < LIVE_ROUTE_CHECKS && state === 'on'; check++) {
    await delay(LIVE_ROUTE_INTERVAL_MS);
    const budget = Math.ceil(deadline - performance.now());
    if (budget <= 0) break;
    const next = await verifyRelayIdentity(port, undefined, budget);
    // A reply that cannot be read does not end an on state.
    if (!next.ok && next.error !== 'absent') continue;
    listener = next;
    state = next.ok ? liveRouteState(next.value.health, id) : undefined;
  }
  return { listener, state };
}

/** With the proxy disabled no refresh runs, so this asks the installed relay whether it accepts the config. */
async function relayRefusesConfig(handle: ProxyUpdateLock): Promise<boolean> {
  const runtime = await resolveProxyBin();
  if (!runtime.ok) return false;
  const configPath = path.join(handle.devflowDir, 'proxy-routing.json');
  const checked = await runDoctorJson(handle, { binPath: runtime.value.binPath, configPath, devflowDir: handle.devflowDir });
  return !checked.ok && checked.error === 'config-error';
}

interface OffReport {
  readonly port: number;
  readonly proxyOn: boolean;
  /** The relay refuses the routing config as it is now. */
  readonly refused: boolean;
  readonly changes: BlockChanges;
  readonly retiredRules?: number;
}

/**
 * @D-PROVIDER-OFF-PROOF Report an off only as far as the running relay or a config check proves it. A relay that
 * refuses the changed config keeps its last one, so the provider stays on while the files say off.
 */
async function reportOff(devflowDir: string, id: OptInProviderId | 'codex', off: OffReport): Promise<void> {
  const { port, proxyOn, refused, changes, retiredRules } = off;
  const { label, offKey } = ROUTING_PROVIDERS[id];
  const config = path.join(devflowDir, 'proxy-routing.json');
  const cause = path.join(devflowDir, 'logs', 'proxy.log');
  const live = offKey === 'write' || refused ? await readLiveRoute(port, id) : undefined;
  // Only a refused connect or another program on the port proves that no relay runs.
  const mayRun = live !== undefined && (live.listener.ok || live.listener.error === 'unreadable');
  // Codex has no block. Only a retired rule is a change that the relay must take.
  const waits = id !== 'codex' || retiredRules !== undefined;
  const again = `then run devflow proxy --provider ${id} --off again.`;
  let why: string | undefined;
  if (refused && waits && mayRun && live.state !== 'off') {
    why = `The relay refuses the routing config ${config}. Repair that file (cause in ${cause}), ${again}`;
  } else if (live?.state === 'on') {
    why = readRoutingBase(devflowDir).kind === 'absent'
      ? `The running relay keeps its last config, because ${config} does not exist. ` +
        `Run devflow proxy ${proxyOn ? '--enable' : '--disable'}, ${again}`
      : `The running relay did not take the change in ${config}. Check that file and ${cause}, ${again}`;
  }
  if (why !== undefined) return proxyUpdateError(`${label} is still on. ${why}`);

  if (retiredRules !== undefined) p.log.info(`Turned off ${retiredRules} fallback ${retiredRules === 1 ? 'rule' : 'rules'}.`);
  if (live?.state === 'off') {
    logBlockChanges(changes);
    p.log.info(`${label}: the running relay reports the route as off.`);
  } else if (refused) {
    logBlockChanges(changes);
  } else {
    await reportBlockEffects(devflowDir, port, changes, { proxyOn });
  }
  if (refused) {
    p.log.warn(`The relay refuses the routing config ${config}, so it cannot start with that file. ` +
      `Repair that file (cause in ${cause}).`);
  }
}

async function removeProviderBlock(handle: ProxyUpdateLock, id: OptInProviderId | 'codex', storedOff?: true,
  base = readRoutingBase(handle.devflowDir), onRetired?: (rules: number) => void,
): Promise<'removed' | 'switched' | 'unchanged' | 'failed'> {
  const removed = await applyExplicitBlockChange(handle, storedOff ? { remove: id, storedOff } : { remove: id }, base);
  if (removed.ok) {
    if (removed.value.warning !== undefined) p.log.warn(removed.value.warning);
    const { retiredRules } = removed.value;
    if (retiredRules !== undefined) onRetired?.(retiredRules);
    return removed.value.kind;
  }
  const { label, offKey } = ROUTING_PROVIDERS[id];
  proxyUpdateError(offKey === 'none' ? `Cannot remove the ${label} routing block (${removed.error}).` : stillOnMessage(id, removed.error));
  return 'failed';
}

/** A failed on or auto says that the route is still off only if the config says so. */
async function reportStillOff(devflowDir: string, id: OptInProviderId, error: string): Promise<void> {
  const { turnedOff } = await readRoutingProviders(devflowDir);
  const state = turnedOff.has(id) ? `${ROUTING_PROVIDERS[id].label} is still off. ` : '';
  proxyUpdateError(`${state}Devflow could not write the routing config (${error}).`);
}

function reportLocalFallback(count: number): void {
  if (count === 0) return;
  p.log.info(`Local fallback: ${count} ${count === 1 ? 'agent' : 'agents'} changed to the default model.`);
}

function reportUnprovedAgents(label: string, agents: ProviderRefreshEffects['unprovedAgents']): void {
  const reset: string[] = [];
  const manual: string[] = [];
  for (const { name, hasDefault } of agents) {
    if (hasDefault && /^[a-z][a-z0-9-]{0,49}$/.exec(name)?.[0] === name) reset.push(name);
    else manual.push(describeEchoedValue(name));
  }
  const warnings: string[] = [];
  if (reset.length > 0) {
    const example = reset.length === 1 ? reset[0] : 'AGENT';
    warnings.push(`Devflow cannot prove the model provider of these agents: ${reset.join(', ')}. They can still use ${label}. ` +
      `For each agent, run devflow agents --set ${example} --model default, then start a new session. This clears the saved model.`);
  }
  if (manual.length > 0) {
    warnings.push(`Devflow cannot reset these agents: ${manual.join(', ')}. Check the model in each agent file before you use the agent.`);
  }
  if (warnings.length > 0) p.log.warn(warnings.join(' '));
}

const BLOCK_CHANGE_TEXT = {
  removed: 'saved routing block removal.',
  off: 'saved the route as off in the routing config.',
  on: 'removed the off setting from the routing config.',
  added: 'saved routing block addition.',
} as const;
type BlockChanges = Readonly<Partial<Record<keyof typeof BLOCK_CHANGE_TEXT, readonly OptInProviderId[]>>>;

/** Print one line for each block change, and count them. */
function logBlockChanges(changes: BlockChanges): number {
  let count = 0;
  for (const kind of ['removed', 'off', 'on', 'added'] as const) {
    for (const id of changes[kind] ?? []) {
      p.log.info(`${ROUTING_PROVIDERS[id].label}: ${BLOCK_CHANGE_TEXT[kind]}`);
      count++;
    }
  }
  return count;
}

/** @D-ROUTING-RELAY-EFFECT A PID alone does not prove which config an adopted listener reads. */
async function reportBlockEffects(
  devflowDir: string, port: number, changes: BlockChanges,
  { restartRequired = false, disableStopsRelay = true, proxyOn = true } = {},
): Promise<void> {
  const count = logBlockChanges(changes);
  if (restartRequired) {
    if (disableStopsRelay) p.log.warn(OLD_RELAY_NOTICE);
    return;
  }
  if (count === 0) return;

  const listener = await verifyRelayIdentity(port);
  // With the proxy disabled, no listener means that no running relay waits for this change.
  if (!proxyOn && !listener.ok && listener.error === 'absent') return;
  if (listener.ok && (listener.value.relayClass === 'old' || listener.value.relayClass === 'identity')) {
    if (disableStopsRelay) p.log.warn(OLD_RELAY_NOTICE);
    return;
  }
  if (listener.ok && listener.value.relayClass === 'capable') {
    const record = readOwnFileSync(path.join(devflowDir, 'proxy.pid'), { maxBytes: 4096, mode: 'private' });
    if (record.kind === 'ok') {
      const pid = await realResolveListeningPid(port);
      if (pid !== null && record.bytes.equals(Buffer.from(relayStartRecord(pid, path.join(devflowDir, 'proxy-routing.json'))))) {
        p.log.info('The relay applies this change at its next reload.');
        return;
      }
    }
  }
  p.log.info('Saved. Devflow cannot confirm that the running relay uses this change.');
}

// ─── Enable ───────────────────────────────────────────────────────────────────

async function runProxyUpdate(work: (handle: ProxyUpdateLock) => Promise<void>): Promise<void> {
  const devflowDir = getDevFlowDirectory();
  try {
    await fs.mkdir(devflowDir, { recursive: true, mode: 0o700 });
  } catch {
    p.log.error(proxyUpdateLockMessage('lock-io'));
    process.exitCode = 1;
    return;
  }
  const result = await withProxyUpdateLock(devflowDir, { wait: 'bounded' }, work);
  if (!result.ok) {
    p.log.error(proxyUpdateLockMessage(result));
    process.exitCode = 1;
  }
}

function checkProxyUpdateLock(handle: ProxyUpdateLock): boolean {
  if (handle.stillHeld()) return true;
  p.log.error(routingConfigWriteMessage('lock-lost'));
  process.exitCode = 1;
  return false;
}

async function checkEnableCodeMode(claudeDir: string, devflowDir: string): Promise<boolean> {
  const signals = await readCodeModeSignals(claudeDir, devflowDir);
  if (!signals.ok || signals.value.env === undefined) {
    p.log.error(CODE_MODE_READ_FAILURE);
  } else if (isCodeModeOn(signals.value.record, signals.value.env)) {
    p.log.error(PROXY_ENABLE_REFUSAL);
  } else {
    return true;
  }
  process.exitCode = 1;
  return false;
}

async function runEnable(portOption: string | undefined): Promise<void> {
  const limit = limitHere('routing');
  if (limit !== null) {
    p.log.error(limit);
    process.exitCode = 1;
    return;
  }
  const read = await readSettingsForUpdate(path.join(getClaudeDirectory(), 'settings.json'), { beforeChanges: true });
  if (!read.ok) {
    p.log.error(read.error);
    process.exitCode = 1;
    return;
  }
  // Refuse before the lock setup creates the machine directory. Check again under the lock.
  if (!(await checkEnableCodeMode(getClaudeDirectory(), getDevFlowDirectory()))) return;
  await runProxyUpdate((handle) => runEnableLocked(handle, portOption));
}

async function runEnableLocked(handle: ProxyUpdateLock, portOption: string | undefined): Promise<void> {
  const { devflowDir } = handle;
  const userClaudeDir = getClaudeDirectory();
  const settingsPath = path.join(userClaudeDir, 'settings.json');
  const { claudeDir, agentsDir: installDir } = getInstallTarget();
  const logPath = path.join(devflowDir, 'logs', 'proxy.log');
  const pidPath = path.join(devflowDir, 'proxy.pid');

  // Only a pre-existing state file gives rollback a managed port.
  const proxyManaged = await proxyJsonExists(devflowDir);
  const priorStateResult = await readProxyState(devflowDir);
  const priorState = proxyManaged && priorStateResult.ok ? priorStateResult.value : undefined;

  const portResult = resolvePort(portOption, priorState?.port ?? DEFAULT_PROXY_PORT);
  if (!portResult.ok) {
    p.log.error(portResult.error);
    process.exitCode = 1;
    return;
  }
  const port = portResult.value;

  if (!(await checkEnableCodeMode(userClaudeDir, devflowDir))) return;

  // D-PROVIDER-OFF-KEY: Devflow cannot apply a saved off that it cannot read. Stop before the first write.
  const override = readOverride(devflowDir);
  if (override.kind === 'unreadable') return proxyUpdateError(unreadableOverrideMessage(devflowDir, override.reason));

  const s = p.spinner();
  s.start('Running preflight checks...');

  // Step 2: Write routing config
  const routing = await writeRoutingConfig(handle, devflowDir, port);
  if (!routing.ok) {
    s.stop('');
    p.log.error(routingConfigWriteMessage(routing.error));
    process.exitCode = 1;
    return;
  }
  const { configPath } = routing.value;
  // SEC-2: restrict the new log folder. openProxyLog sets the individual file mode.
  try {
    await fs.mkdir(path.join(devflowDir, 'logs'), { recursive: true, mode: 0o700 });
  } catch {
    s.stop('');
    p.log.error('Cannot create the proxy log folder.');
    process.exitCode = 1;
    return;
  }

  // Step 3: Check runtime, listener and settings.
  const preflightDeps = buildRealPreflightDeps({
    settingsPath,
    // runEnable propagates settings read errors (init.ts swallows — see swallowSettingsReadError)
    swallowSettingsReadError: false,
    onWarn: (msg) => { s.stop(''); p.log.warn(msg); s.start(''); },
  });
  const preflightResult = await runProxyPreflight(
    port,
    { ...preflightDeps, validateSettingsShape: hasEnableSettingsShape },
  );
  if (!preflightResult.ok) {
    s.stop(color.red('Preflight failed'));
    p.log.error(preflightResult.error);
    process.exitCode = 1;
    return;
  }
  const { binPath, npxWarning, adopted, version: installedVersion } = preflightResult.value;

  const removed: OptInProviderId[] = [];
  const switchedOff: OptInProviderId[] = [];
  let removalFailed = false;
  if (override.kind === 'valid') {
    // D-FALLBACK-REFRESH: A stored off keeps blocks that enabled user rules need.
    for (const id of Object.keys(override.map).filter(isRoutingProviderId)) {
      if ((id !== 'codex' && !isOptInProviderId(id)) || override.map[id] !== 'off') continue;
      const change = await removeProviderBlock(handle, id, true);
      if (change === 'removed' && isOptInProviderId(id)) removed.push(id);
      if (change === 'switched' && isOptInProviderId(id)) switchedOff.push(id);
      if (change === 'failed') removalFailed = true;
    }
  }
  if (removalFailed) {
    s.stop('');
    await reportBlockEffects(devflowDir, port, { removed, off: switchedOff });
    return;
  }

  /**
   * D-ENABLE-ROLLBACK-CONVERGE: Leave settings.json and the agent mapping unchanged.
   * Keep the managed port so disable can match the URL in the unchanged settings.
   * If one rollback step fails, still attempt the other steps.
   */
  const rollbackProxyState = async (): Promise<Result<void, string>> => {
    const failures: string[] = [];
    if (!handle.stillHeld()) return Err(routingConfigWriteMessage('lock-lost'));
    const state = await writeProxyState(devflowDir, buildProxyState({
      enabled: false,
      port: priorState?.port ?? port,
      binPath,
      configPath,
      devflowVersion: getDevflowVersion(),
      nodePath: null, cliPath: null,
    }));
    if (!state.ok) failures.push(`Proxy state: ${state.error}`);

    if (!handle.stillHeld()) return Err(routingConfigWriteMessage('lock-lost'));
    try {
      await syncManifestFeature(devflowDir, 'proxy', false);
    } catch (err) {
      failures.push(`Manifest: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (!handle.stillHeld()) return Err(routingConfigWriteMessage('lock-lost'));
    try {
      const agents = await reapplyAgentMappingLocked(handle, { installDir, devflowDir, proxyEnabled: false });
      for (const { message } of formatLinksSummary(agents)) p.log.warn(message);
      if (agents.refusedFolders.length > 0) failures.push('Devflow could not use the installed agent folder.');
      failures.push(...agents.failed);
    } catch (err) {
      failures.push(`Agent restoration: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (failures.length === 0) return Ok(undefined);
    return Err(`Could not complete proxy rollback. Check proxy state, manifest, and installed agents.\n${failures.join('\n')}`);
  };

  const reportEnableFailure = (message: string, relayMayRemain = false): void => {
    const lines = [message];
    if (relayMayRemain) lines.push(`A relay may still listen on port ${port}. Check that port before you retry.`);
    if (priorState?.enabled) lines.push('Run `devflow proxy --disable` to remove the previous routing settings.');
    p.log.error(lines.join('\n'));
    process.exitCode = 1;
  };

  s.message('Writing proxy state...');

  // Step 4: Write proxy.json enabled:true
  const newState = buildProxyState({
    enabled: true,
    port,
    binPath,
    configPath,
    devflowVersion: getDevflowVersion(),
    ...recordTrustedEntries(),
  });
  if (!handle.stillHeld()) {
    s.stop('');
    reportEnableFailure(routingConfigWriteMessage('lock-lost'));
    return;
  }
  const writeStateResult = await writeProxyState(devflowDir, newState);
  if (!writeStateResult.ok) {
    s.stop(color.red('Failed to write proxy state'));
    p.log.error(writeStateResult.error);
    process.exitCode = 1;
    return;
  }

  let doctorBase = readRoutingBase(devflowDir);
  let routingRepaired = false;
  const checkRouting = async (initial: Awaited<ReturnType<typeof verifyRelayIdentity>>): Promise<EnableDoctorCheck> => {
    const check = (input: string) => runDoctorJson(handle, { binPath, configPath: input, devflowDir });
    const doctor = await check(configPath);
    if (doctor.ok || doctor.error !== 'config-error' || (initial.ok && initial.value.relayClass !== 'capable')) return doctor;

    /** D-FALLBACK-ENABLE-HEAL: Repair only devflow rules. The candidate gets one check under this lock. */
    const repair = await repairOwnedRouting(handle, {
      base: doctorBase, check, claudeDir, resolveBin: async () => Ok(preflightResult.value),
      demote: async () => {
        await reapplyAgentMappingLocked(handle, { installDir, devflowDir, proxyEnabled: true, agentGate: () => 'keep', linkPolicy: 'skip' });
      },
      recheck: async () => sameRoutingListener(initial, await verifyRelayIdentity(port, undefined, ENABLE_IDENTITY_BUDGET_MS)),
      log: message => logProxyDiagnostic(devflowDir, `[proxy enable] ${message}`),
    });
    if (repair.kind === 'committed') {
      doctorBase = repair.base;
      routingRepaired = true;
      return Ok(repair.result);
    }
    return repair.kind === 'failed' && repair.candidateConfigError ? Err('user-config') : doctor;
  };

  /** D-FALLBACK-ENABLE-HEAL: A stale rule can block launch. Check its file before cold start. */
  const coldCheck = !adopted && hasOwnedRoutingRules(doctorBase)
    ? await checkRouting({ ok: false, error: 'absent' }) : undefined;
  if (coldCheck !== undefined && (!coldCheck.ok || !coldCheck.value.versionOk)) {
    const rollback = await rollbackProxyState();
    s.stop(color.red('Routing verification failed'));
    reportEnableFailure(withRollbackFailure(enableDoctorMessage(coldCheck.ok ? 'bad-version' : coldCheck.error, logPath), rollback));
    return;
  }

  // D-CURSOR-ROUTE-GONE: The relay reads the old names as Grok, so no file may hold one at its start.
  const reset = await resetCursorRouteFilesLocked(handle, { installDir });
  if (!reset.ok) {
    const rollback = await rollbackProxyState();
    s.stop(color.red('Cannot update the installed agents'));
    reportEnableFailure(withRollbackFailure(`${ROUTE_RESET_FAILED} ${reset.error}`, rollback));
    return;
  }

  await showRoutingNotices(devflowDir, message => {
    s.stop('');
    try { p.log.warn(message); } finally { s.start(''); }
  });

  // Step 5: Spawn relay and wait for port
  if (!adopted) {
    s.message('Starting relay...');
  }
  const spawnDeps = buildRealSpawnAndWaitDeps(devflowDir);
  const spawnResult = await spawnRelayAndWaitForPort(
    port,
    binPath,
    configPath,
    logPath,
    pidPath,
    adopted,
    spawnDeps,
  ).catch((error: unknown): RelayStartFailure => ({ ok: false, reason: error instanceof Error ? error.message : String(error) }));
  if (!spawnResult.ok) {
    const { reason } = spawnResult;
    const logged = await appendProxyLog(devflowDir, `[proxy enable] relay start failed: ${reason}`);
    spawnDeps.stopSpawnedRelay();
    const rollback = await rollbackProxyState();
    s.stop(color.red('Relay failed to start'));
    reportEnableFailure(withRollbackFailure(`Proxy failed to start${logged ? ` — check ${logPath}` : `: ${reason}`}`, rollback));
    return;
  }
  const { spawnedPid } = spawnResult;

  // Step 6: Prove listener identity and validate routing before the settings pass.
  s.message('Verifying routing connection...');
  const verifyResult = await runPostSpawnVerification(
    handle,
    { port, binPath, configPath, logPath, spawnedPid },
    {
      verifyIdentity: verifyRelayIdentity,
      runDoctor: runDoctorJson,
      checkRouting: async identity => {
        const current = readRoutingBase(devflowDir);
        if (coldCheck !== undefined) return sameRoutingEntry(doctorBase, current) ? coldCheck : Err('live-changed');
        doctorBase = current;
        return checkRouting({ ok: true, value: identity });
      },
      killProcess: spawnDeps.stopSpawnedRelay,
      writeDisabledProxyState: rollbackProxyState,
    },
  );
  if (!verifyResult.ok) {
    // Rollback and conditional kill already applied inside runPostSpawnVerification
    s.stop(color.red('Routing verification failed'));
    reportEnableFailure(verifyResult.error, spawnedPid === undefined);
    return;
  }

  // A detached launch can report an existing listener. Only a direct child proves its launch config.
  const savedPid = spawnedPid !== undefined && handle.stillHeld() &&
    await writeFileAtomicExclusive(pidPath, relayStartRecord(spawnedPid, configPath), { exactMode: 0o600 }, handle.stillHeld)
      .catch(() => false);

  s.message('Updating settings...');

  // Step 7: Atomic settings mutation
  const settingsResult = await applyEnableSettingsPass(handle, settingsPath, devflowDir, port);
  if (!settingsResult.ok) {
    const rollback = await rollbackProxyState();
    if (spawnedPid !== undefined) spawnDeps.stopSpawnedRelay();
    s.stop(color.red('Cannot update settings'));
    reportEnableFailure(withRollbackFailure(settingsResult.error, rollback), spawnedPid === undefined);
    return;
  }

  if (savedPid && spawnedPid !== undefined) {
    await retireRelayUpgradeAfterEnableLocked(handle, port, installedVersion, spawnedPid);
  }
  let unrecorded: UnrecordedRelay | undefined;
  if (adopted) {
    await restoreRelayPidRecord(handle, port);
    unrecorded = await readUnrecordedRelay(devflowDir, port, await verifyRelayIdentity(port));
  }

  // Step 8: Sync manifest
  if (!handle.stillHeld()) {
    s.stop('');
    reportEnableFailure(routingConfigWriteMessage('lock-lost'));
    return;
  }
  await syncManifestFeature(devflowDir, 'proxy', true);

  // Step 9: Let the locked pass warm the catalogs it needs.
  s.message('Updating routing models...');
  let effects: ProviderRefreshEffects | undefined;
  let restartRequired = false;
  const refreshed = await refreshLocked(handle, {
    claudeDir, doctorBase, doctorResult: verifyResult.value, routingRepaired, context: 'explicit',
    onRestartRequired: () => { restartRequired = true; },
    warmExternalCatalog: true, onEffects: result => { effects = result; },
  });
  if (refreshed === 'failed') p.log.warn('Cannot update the provider sign-in states.');
  if (effects?.agentApplyFailed) {
    s.stop('');
    proxyUpdateError('Cannot reapply the saved agent mapping.');
  } else {
    s.stop(color.green('External model routing enabled'));
  }
  const added = effects?.added ?? [];
  if (removed.length + switchedOff.length + added.length > 0) reportLocalFallback(effects?.fellBack ?? 0);
  await reportBlockEffects(devflowDir, port, { removed, off: switchedOff, added },
    { restartRequired, disableStopsRelay: unrecorded?.startedPid !== null });
  if (unrecorded !== undefined) p.log.warn(unrecordedRelayNotice(port, unrecorded, '--enable', true));
  if (effects?.agentApplyFailed) return;

  // D-P4-1: applies-on-restart — env var takes effect only for new sessions
  p.log.info(color.dim('Context-window enforcement disabled for relay-routed models — applies to new Claude Code sessions'));

  if (adopted) {
    p.log.info(`Relay already running on port ${port} — adopted`);
  } else {
    p.log.success(`Relay started on port ${port}`);
  }

  if (npxWarning) {
    p.log.warn('Relay binary resolved from npx cache — may not persist across reboots; run devflow init to reinstall');
  }

  if (effects && effects.restored > 0) {
    p.log.info(`Restored external model mapping for ${effects.restored} agent(s)`);
  }

  p.log.info(color.dim('Takes effect in new Claude Code sessions. Use devflow agents to configure per-agent models.'));
}

// ─── Disable ──────────────────────────────────────────────────────────────────

async function runDisable(): Promise<void> {
  const read = await readSettingsForUpdate(path.join(getClaudeDirectory(), 'settings.json'), { beforeChanges: true });
  if (!read.ok) {
    p.log.error(read.error);
    process.exitCode = 1;
    return;
  }
  await runProxyUpdate(runDisableLocked);
}

async function runDisableLocked(handle: ProxyUpdateLock): Promise<void> {
  const { devflowDir } = handle;
  const userClaudeDir = getClaudeDirectory();
  const settingsPath = path.join(userClaudeDir, 'settings.json');
  const { agentsDir: installDir } = getInstallTarget();

  // Read prior state FIRST (before settings pass) to determine managed port.
  // applyDisableToSettings strips ANTHROPIC_BASE_URL only when the URL
  // port matches the port Devflow manages — callers must supply it. Reading
  // proxy.json here also consolidates state for Step 2 below.
  //
  // D-STRIP-1: readProxyState() cannot distinguish "file absent" from "file present
  // with the default port", so the env strip is gated on the file's existence — the
  // only evidence that Devflow ever wrote those vars. Must be read before Step 2
  // creates the file. Hook removal is NOT gated: our hooks are ours to remove on
  // every path.
  const proxyManaged = await proxyJsonExists(devflowDir);
  const priorStateResult = await readProxyState(devflowDir);
  const priorState = priorStateResult.ok ? priorStateResult.value : null;
  const managedPort = priorState?.port ?? DEFAULT_PROXY_PORT;

  // Recheck under the lock before the settings pass.
  const read = await readSettingsForUpdate(settingsPath);
  if (!read.ok) {
    p.log.error(read.error);
    process.exitCode = 1;
    return;
  }
  const settingsContent = read.text ?? '{}';

  let parsedSettings: Settings;
  try {
    parsedSettings = JSON.parse(settingsContent) as Settings;
  } catch {
    p.log.error('settings.json is malformed — fix it before disabling the proxy');
    process.exitCode = 1;
    return;
  }

  if (applyProxyTeardownToSettings(parsedSettings, proxyManaged ? managedPort : undefined)) {
    if (!checkProxyUpdateLock(handle)) return;
    const written = await writeProxySettings(settingsPath, parsedSettings);
    if (!written.ok) {
      p.log.error(written.error);
      process.exitCode = 1;
      return;
    }
  }

  // Step 2: Write proxy.json enabled:false (keep port/binPath/configPath)
  const disabledState = buildProxyState({
    enabled: false,
    port: priorState?.port ?? DEFAULT_PROXY_PORT,
    binPath: priorState?.binPath ?? null,
    configPath: priorState?.configPath ?? null,
    devflowVersion: getDevflowVersion(),
    nodePath: null, cliPath: null,
  });
  if (!checkProxyUpdateLock(handle)) return;
  const writeDisabledResult = await writeProxyState(devflowDir, disabledState);
  if (!writeDisabledResult.ok) {
    p.log.error(`Could not write proxy state: ${writeDisabledResult.error}`);
    process.exitCode = 1;
    return;
  }

  if (cleanupProviderState(handle, devflowDir, 'disable') !== 'done') {
    await logProxyDiagnostic(devflowDir, '[provider cleanup] Could not finish disable cleanup.');
  }

  // Step 3: Sync manifest
  if (!checkProxyUpdateLock(handle)) return;
  await syncManifestFeature(devflowDir, 'proxy', false);

  // Step 4: Revert external agents to shipped defaults
  if (!checkProxyUpdateLock(handle)) return;
  const revertResult = await reapplyAgentMappingLocked(handle, { installDir, devflowDir, proxyEnabled: false });
  for (const { message } of formatLinksSummary(revertResult)) p.log.warn(message);
  if (revertResult.failed.length > 0 || revertResult.refusedFolders.length > 0) {
    p.log.error('Cannot restore all installed agents.');
    process.exitCode = 1;
  } else {
    p.log.success('External model routing disabled');
  }

  // Step 5: Stop only a relay that Devflow can prove it started.
  await restoreRelayPidRecord(handle, managedPort);
  await reportRelayStop(devflowDir, managedPort);

  // Existing sessions keep the relay URL that they read at start.
  p.log.warn(
    'Already-running Claude Code sessions remain routed through the relay until they are restarted. ' +
    'Restart Claude Code to fully stop routing in those sessions.',
  );
}

async function reportRelayStop(devflowDir: string, managedPort: number): Promise<void> {
  const pidPath = path.join(devflowDir, 'proxy.pid');
  const recordedPid = await readPidFile(pidPath);
  const identity = await verifyRelayIdentity(managedPort);
  if (recordedPid !== null) {
    const unownedNotice = await unownedRelayNotice(managedPort, recordedPid, identity);
    if (unownedNotice !== null) {
      // Keep the record for status. Do not signal either process on this path.
      p.log.warn(`${unownedNotice} Devflow left it running.`);
      return;
    }
  }
  const unrecorded = await readUnrecordedRelay(devflowDir, managedPort, identity);
  if (unrecorded !== undefined) {
    p.log.warn(unrecordedRelayNotice(managedPort, unrecorded, '--disable', false));
    return;
  }
  if (recordedPid === null && !identity.ok && identity.error === 'unreadable') {
    p.log.warn(`Devflow has no PID record and cannot verify the listener on port ${managedPort}. A relay can still run there. ` +
      `${findListenerStep(managedPort)}. Check that process before you stop it.`);
    return;
  }

  const terminateResult = await terminateRelay(pidPath, path.join(devflowDir, '.proxy-spawn.lock'), managedPort);
  switch (terminateResult) {
    case 'killed':
      p.log.info('Relay process stopped.');
      break;
    case 'not-running':
      p.log.info(color.dim('Relay process was not running.'));
      break;
    case 'identity-unconfirmed':
      p.log.warn(
        `PID from proxy.pid is alive but the relay identity could not be confirmed ` +
        `(port ${managedPort} is not responding as our relay). ` +
        `Inspect the process before stopping it manually.`,
      );
      break;
    case 'kill-failed':
      p.log.warn(
        `Relay process (pid recorded in proxy.pid) did not stop after SIGTERM + SIGKILL. ` +
        `It may still be running — check with: kill -0 <pid>`,
      );
      break;
  }
}
