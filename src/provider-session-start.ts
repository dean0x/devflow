import { spawn, type SpawnOptions } from 'node:child_process';
import { mkdirSync, opendirSync, rmdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { peekDoctorMarker } from './core/doctor-json.js';
import { isClaudeConfigPath } from './core/paths.js';
import { ensurePrivateFolder } from './core/private-folder.js';
import { renderNotice } from './core/provider-fallback.js';
import {
  PROVIDER_NOTICE_CLAIM_DIR, isRefreshThrottled, parseNoticeOccurrenceTime, readProviderState,
  type ProviderStateRead,
} from './core/provider-state-file.js';
import { logProxyDiagnostic, scrubChildEnv } from './core/proxy-log.js';
import { isProxyEnabled, readProxyState, recordTrustedEntries, resolveProxyBin } from './core/proxy-state.js';
import { verifyRelayIdentity, type InstalledRelay, type RelayProbe, type RelayRestartDecision } from './core/relay-identity.js';
import { peekProxySpawnLock, peekProxyUpdateLock, proxyUpdateLockMessage, withProxyUpdateLock, type ProxyUpdateLock } from './core/proxy-update-lock.js';
import { canLaunchRelayUpgrade, describeRelayUpgrade, isConfigReason, isVersionHold } from './core/relay-upgrade.js';
import { readOwnFileSync } from './core/read-own-file.js';
import { compareRelayVersions, parseRelayPid, PINNED_RELAY_VERSION, RELAY_PID_POLICY } from './core/relay-facts.js';
import { clearRelayHold, hasRelayHoldForSavedPid, writeRelayHold } from './core/relay-hold-file.js';
import { showRoutingNotices } from './core/routing-notices.js';
import { ROUTE_RESET_FAILED } from './core/routing-providers.js';

interface DetachedRefresh {
  once(event: 'error', listener: () => void): unknown;
  unref(): void;
}

export interface SessionStartDeps {
  readonly devflowDir?: string;
  readonly claudeDir?: string;
  readonly spawnRefresh?: (file: string, args: readonly string[], opts: SpawnOptions) => DetachedRefresh;
  readonly log?: typeof logProxyDiagnostic;
  readonly readSnapshot?: (devflowDir: string) => ProviderStateRead | Promise<ProviderStateRead>;
  readonly print?: (text: string) => void;
}

const MAX_PRUNE_ENTRIES = 64;
const PRIVATE_DIR_MODE = 0o700;
const INVALID_SNAPSHOT = '[provider session start] Invalid provider state.';
const CLAIM_FAILED = '[provider session start] Cannot claim provider notice.';

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

function makePrivateFolder(dir: string): 'created' | 'exists' | 'failed' {
  try {
    mkdirSync(dir, { mode: PRIVATE_DIR_MODE });
    return 'created';
  } catch (err) {
    return errorCode(err) === 'EEXIST' ? 'exists' : 'failed';
  }
}

function pruneNoticeClaims(handle: ProxyUpdateLock, folder: string, before: number): boolean {
  const entries = opendirSync(folder, { bufferSize: 1 });
  try {
    for (let index = 0; index < MAX_PRUNE_ENTRIES; index++) {
      const entry = entries.readSync();
      if (entry === null) break;
      if (!entry.isDirectory()) continue;
      const at = parseNoticeOccurrenceTime(entry.name);
      if (at === null || at >= before) continue;
      if (!handle.stillHeld()) return false;
      try {
        rmdirSync(join(folder, entry.name));
      } catch (err) {
        const code = errorCode(err);
        if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') return false;
      }
    }
    return true;
  } finally {
    entries.closeSync();
  }
}

/** @D-NOTICE-CLAIM Serialize the current occurrence check and claim with publication. */
async function showNotice(devflowDir: string, occurrence: string, print: (text: string) => void): Promise<string | null> {
  const result = await withProxyUpdateLock(devflowDir, { wait: 'none' }, async handle => {
    if (!(await isProxyEnabled(handle.devflowDir))) return null;
    const current = readProviderState(handle.devflowDir);
    if (current.kind === 'invalid') return INVALID_SNAPSHOT;
    const notice = current.kind === 'valid' ? current.value.notice : null;
    if (notice?.occurrence !== occurrence) return null;

    const at = parseNoticeOccurrenceTime(occurrence);
    if (at === null || !handle.stillHeld()) return CLAIM_FAILED;
    const folder = join(handle.devflowDir, PROVIDER_NOTICE_CLAIM_DIR);
    if (!ensurePrivateFolder(folder)) return CLAIM_FAILED;
    if (!handle.stillHeld()) return CLAIM_FAILED;
    const claim = makePrivateFolder(join(folder, occurrence));
    if (claim !== 'created') return claim === 'exists' ? null : CLAIM_FAILED;

    const text = renderNotice(notice.items);
    if (text !== '') print(text);
    return pruneNoticeClaims(handle, folder, at) ? null : '[provider session start] Cannot prune provider notices.';
  });
  if (result.ok) return result.value;
  if (result.error === 'busy') return null;
  return result.error === 'refused' ? `${CLAIM_FAILED} ${proxyUpdateLockMessage(result, 'diagnostic')}` : CLAIM_FAILED;
}

/**
 * D-REFRESH-RUNNER: Callers supply the CLI from a validated install. Do not inherit the parent environment.
 * @D-RELAY-COLD-SWAP Only a launch with swapRelay waits for an idle relay before its refresh. A save in the picker never waits.
 */
export function launchProviderRefresh(cli: string, devflowDir: string, claudeDir: string | undefined,
  ifStale: boolean, onError: () => void, spawnRefresh: NonNullable<SessionStartDeps['spawnRefresh']> = spawn,
  swapRelay = false): void {
  const args = [cli, 'proxy', '--refresh-state', '--background-refresh'];
  if (swapRelay) args.push('--swap-relay');
  if (ifStale) args.push('--if-stale');
  if (isClaudeConfigPath(claudeDir)) {
    args.push('--claude-config-dir', process.platform === 'win32' ? claudeDir : resolve(claudeDir));
  }
  const child = spawnRefresh(process.execPath, args, {
    cwd: devflowDir, stdio: 'ignore', detached: true, env: scrubChildEnv(),
  });
  child.once('error', onError);
  child.unref();
}

type SavedRelay = { readonly port: number; readonly binPath: string | null; readonly configPath: string | null };
type HoldTarget = Readonly<{
  pid: number | undefined; decision: RelayRestartDecision; installed: InstalledRelay | undefined; holdWanted: boolean;
}>;
type HoldLaunchOutcome = 'refused' | 'dispatched' | 'failed';
const RELAY_IDENTITY_BUDGET_MS = 2_000;

async function countHeldForProbe(devflowDir: string, probe: RelayProbe): Promise<number | undefined> {
  if (!isVersionHold(probe)) return undefined;
  const { readHeldCount } = await import('./core/agent-models.js');
  return readHeldCount(devflowDir);
}

/** @D-RELAY-COLD-SWAP Session start and init share the decision. Only session start needs the count. */
async function describeSavedRelay(devflowDir: string, saved: SavedRelay, countHeld: boolean, log = logProxyDiagnostic): Promise<{
  readonly upgrade: ReturnType<typeof describeRelayUpgrade>; readonly target: HoldTarget; readonly relayDown: boolean;
}> {
  const [probe, bin] = await Promise.all([verifyRelayIdentity(saved.port, undefined, RELAY_IDENTITY_BUDGET_MS), resolveProxyBin()]);
  const installed = bin.ok ? bin.value : undefined;
  let count: number | undefined;
  if (countHeld) {
    // A display failure must not prevent a refresh or a relay upgrade.
    try { count = await countHeldForProbe(devflowDir, probe); }
    catch { await log(devflowDir, '[provider session start] Cannot count held agents.'); }
  }
  const upgrade = describeRelayUpgrade(devflowDir, probe, saved, installed, undefined, count);
  return { upgrade, relayDown: !probe.ok && probe.error === 'absent', target: { pid: probe.ok ? probe.value.pid : undefined, decision: upgrade.decision,
    installed, holdWanted: upgrade.parts !== undefined } };
}

/** @D-RELAY-HOLD-DISPLAY Publish from a fresh decision. Keep the session notice on the outer probe. */
async function syncRelayHold(devflowDir: string, target: HoldTarget, outcome: HoldLaunchOutcome | undefined,
  deps: Pick<SessionStartDeps, 'log'>): Promise<void> {
  if (!target.holdWanted && !hasRelayHoldForSavedPid(devflowDir)) return;
  const result = await withProxyUpdateLock(devflowDir, { wait: 'none' }, async handle => {
    const dir = handle.devflowDir;
    const state = await readProxyState(dir, true);
    if (!state.ok || !state.value.enabled) return;
    const probe = await verifyRelayIdentity(state.value.port, undefined, RELAY_IDENTITY_BUDGET_MS);
    const pidFile = readOwnFileSync(join(dir, 'proxy.pid'), RELAY_PID_POLICY);
    if (!probe.ok || probe.value.pid === undefined || pidFile.kind !== 'ok' || parseRelayPid(pidFile.bytes) !== probe.value.pid) return;

    const { pid, version } = probe.value;
    const count = await countHeldForProbe(dir, probe);
    const now = Date.now();
    const { decision, parts } = describeRelayUpgrade(dir, probe, state.value, target.installed, now, count);
    if (outcome !== undefined && (pid !== target.pid || decision !== target.decision)) return;
    const keep = outcome === undefined ? decision === 'hint' || decision === 'wait' : outcome !== 'dispatched';
    if (!keep || parts === undefined || count === undefined) return clearRelayHold(handle, pid);

    const runningOrder = compareRelayVersions(version, PINNED_RELAY_VERSION);
    const installedOrder = compareRelayVersions(target.installed?.version, PINNED_RELAY_VERSION);
    return writeRelayHold(handle, { pid, count, running: runningOrder !== null && runningOrder < 0 ? version : null,
      commands: installedOrder !== null && installedOrder >= 0 }, now);
  });
  if (result.ok ? result.value?.ok === false : result.error !== 'busy') {
    const detail = !result.ok && result.error === 'refused' ? ` ${proxyUpdateLockMessage(result, 'diagnostic')}` : '';
    await (deps.log ?? logProxyDiagnostic)(devflowDir, `[provider session start] Cannot save relay hold state.${detail}`);
  }
}

async function readSwapDecision(devflowDir: string): Promise<RelayRestartDecision> {
  const state = await readProxyState(devflowDir);
  return state.ok && state.value.enabled ? (await describeSavedRelay(devflowDir, state.value, false)).upgrade.decision : 'none';
}

/**
 * @D-RELAY-COLD-SWAP After init releases its lock, show the notices if the relay update is due.
 * Start the refresh only if the launch guards pass and the CLI path is trusted.
 * `agentsWait`: an agent does not hold its saved model yet, so the refresh also starts with no relay update due.
 */
export async function launchRefreshAfterInit(proxyEnabled: boolean, devflowDir: string, claudeDir: string,
  print: (text: string) => void, spawnRefresh?: SessionStartDeps['spawnRefresh'],
  trustedEntries: typeof recordTrustedEntries = recordTrustedEntries,
  readDecision: (devflowDir: string) => Promise<RelayRestartDecision> = readSwapDecision,
  agentsWait = false): Promise<'launched' | 'skipped' | 'failed'> {
  if (!proxyEnabled) return 'skipped';
  try {
    const decision = await readDecision(devflowDir);
    const swap = decision === 'cold' || decision === 'restart';
    if (!swap && !agentsWait) return 'skipped';
    if (swap) {
      await showRoutingNotices(devflowDir, print);
      if (!canLaunchRelayUpgrade(devflowDir)) return 'skipped';
    }
    const { cliPath } = trustedEntries();
    if (cliPath === null) return 'skipped';
    launchProviderRefresh(cliPath, devflowDir, claudeDir, false, () => { /* The next session checks again. */ }, spawnRefresh, decision === 'cold');
    return 'launched';
  } catch {
    return 'failed';
  }
}

/** @D-REFRESH-RUNNER Claim the provider notice before the final lock checks. */
async function canRefreshAfterNotice(devflowDir: string, deps: SessionStartDeps, upgrade: boolean,
  print: (text: string) => void): Promise<boolean> {
  const log = deps.log ?? logProxyDiagnostic;
  const snapshot = await (deps.readSnapshot ?? readProviderState)(devflowDir);
  if (snapshot.kind === 'invalid') await log(devflowDir, INVALID_SNAPSHOT);
  if (snapshot.kind === 'valid') {
    const { notice } = snapshot.value;
    if (notice != null) {
      const diagnostic = await showNotice(devflowDir, notice.occurrence, print);
      if (diagnostic !== null) await log(devflowDir, diagnostic);
    }
    if (!upgrade && isRefreshThrottled(snapshot.value) && peekProxySpawnLock(devflowDir) !== 'abandoned') return false;
  }
  if (peekProxyUpdateLock(devflowDir) !== 'free' || peekDoctorMarker(devflowDir) !== 'free') return false;
  return !upgrade || canLaunchRelayUpgrade(devflowDir);
}

/**
 * D-CURSOR-ROUTE-GONE: The hook starts a relay after this entry returns, so reset the installed files first.
 * The holder of a busy lock does its own reset. A failure never stops the notices or the refresh.
 */
async function resetBeforeRelayStart(devflowDir: string, { claudeDir, log = logProxyDiagnostic }: SessionStartDeps): Promise<void> {
  try {
    const [{ resetRemovedRoute }, { getInstallTarget }] = await Promise.all([
      import('./core/provider-refresh.js'), import('./targets/claude-code/install-targets.js')]);
    // The hook passes an empty argument when CLAUDE_CONFIG_DIR is not set.
    const target = getInstallTarget(isClaudeConfigPath(claudeDir) ? claudeDir : undefined);
    const result = await withProxyUpdateLock(devflowDir, { wait: 'none' }, handle => resetRemovedRoute(handle, target.claudeDir, { log }));
    if (result.ok || result.error === 'busy') return;
    const message = result.error === 'refused' ? proxyUpdateLockMessage(result, 'diagnostic') : `Update lock: ${result.error}.`;
    await log(devflowDir, `[agent reset] ${ROUTE_RESET_FAILED} ${message}`);
  } catch {
    await log(devflowDir, `[agent reset] ${ROUTE_RESET_FAILED}`);
  }
}

/** @D-RELAY-COLD-SWAP A cold swap and a handover both skip the refresh throttle. */
export async function runSessionStart(deps: SessionStartDeps = {}): Promise<0> {
  const devflowDir = deps.devflowDir ?? process.cwd();
  const logFailure = () => (deps.log ?? logProxyDiagnostic)(devflowDir, '[provider session start] Cannot launch provider refresh.');
  try {
    const state = await readProxyState(devflowDir);
    if (!state.ok || !state.value.enabled) return 0;
    const print = deps.print ?? (text => process.stdout.write(text));
    let printed = false;
    const printLine = (text: string) => { print((printed ? '\n' : '') + text); printed = true; };
    await showRoutingNotices(devflowDir, printLine);
    const { upgrade: { decision: skew, notice: upgradeNotice, reason }, target, relayDown } =
      await describeSavedRelay(devflowDir, state.value, true, deps.log);
    if (relayDown) await resetBeforeRelayStart(devflowDir, deps);
    const syncHold = (outcome?: HoldLaunchOutcome) => syncRelayHold(devflowDir, target, outcome, deps);
    const swapPending = skew === 'restart' || skew === 'cold';
    const upgrade = swapPending && canLaunchRelayUpgrade(devflowDir);
    const heldSwap = swapPending && target.holdWanted;
    let upgradePrinted = false;
    const printUpgradeNotice = () => {
      if (upgradePrinted || upgradeNotice === undefined) return;
      printLine(upgradeNotice);
      upgradePrinted = true;
    };
    if (!heldSwap) {
      if (skew === 'hint' || skew === 'wait' || (swapPending && !upgrade)) printUpgradeNotice();
      await syncHold();
    }
    const launch = await canRefreshAfterNotice(devflowDir, deps, upgrade, printLine);
    if (heldSwap) {
      // A refused swap can still permit the regular refresh.
      const dispatch = launch && upgrade;
      if (!dispatch) printUpgradeNotice();
      await syncHold(dispatch ? 'dispatched' : 'refused');
    } else if (!launch && upgrade) printUpgradeNotice();
    if (!launch) return 0;
    const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
    const reportLaunchFailure = async () => {
      if (upgrade || target.holdWanted) printUpgradeNotice();
      if (target.holdWanted) await syncHold('failed');
      await logFailure();
    };
    // After a failed config check, the refresh checks the config again. It swaps only a relay that has no handover.
    const swapRelay = skew === 'cold' || isConfigReason(reason);
    try {
      launchProviderRefresh(cli, devflowDir, deps.claudeDir, !upgrade, () => { void reportLaunchFailure(); }, deps.spawnRefresh, swapRelay);
    } catch {
      await reportLaunchFailure();
    }
  } catch {
    await logFailure();
  }
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runSessionStart({ claudeDir: process.argv[2] });
}
