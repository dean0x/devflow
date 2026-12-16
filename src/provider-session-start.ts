import { spawn, type SpawnOptions } from 'node:child_process';
import { mkdirSync, opendirSync, rmdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { peekDoctorMarker } from './core/doctor-json.js';
import { ensurePrivateFolder } from './core/private-folder.js';
import { renderNotice } from './core/provider-fallback.js';
import {
  PROVIDER_NOTICE_CLAIM_DIR, isRefreshThrottled, parseNoticeOccurrenceTime, readProviderState,
  type ProviderStateRead,
} from './core/provider-state-file.js';
import { logProxyDiagnostic, scrubChildEnv } from './core/proxy-log.js';
import { isProxyEnabled, readProxyState, recordTrustedEntries, resolveProxyBin } from './core/proxy-state.js';
import { verifyRelayIdentity, type RelayRestartDecision } from './core/relay-identity.js';
import { peekProxySpawnLock, peekProxyUpdateLock, withProxyUpdateLock, type ProxyUpdateLock } from './core/proxy-update-lock.js';
import { canLaunchRelayUpgrade, describeRelayUpgrade } from './core/relay-upgrade.js';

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
  return result.error === 'busy' ? null : CLAIM_FAILED;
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
  if (claudeDir !== undefined && isAbsolute(claudeDir)) args.push('--claude-config-dir', resolve(claudeDir));
  const child = spawnRefresh(process.execPath, args, {
    cwd: devflowDir, stdio: 'ignore', detached: true, env: scrubChildEnv(),
  });
  child.once('error', onError);
  child.unref();
}

type SavedRelay = { readonly port: number; readonly binPath: string | null; readonly configPath: string | null };

/** @D-RELAY-COLD-SWAP The decision and the text for the relay that the saved state names. Session start and init read it here. */
async function describeSavedRelay(devflowDir: string, saved: SavedRelay): Promise<ReturnType<typeof describeRelayUpgrade>> {
  const [identity, installed] = await Promise.all([verifyRelayIdentity(saved.port, undefined, 2_000), resolveProxyBin()]);
  return describeRelayUpgrade(devflowDir, identity, saved, installed.ok ? installed.value : undefined);
}

async function readSwapDecision(devflowDir: string): Promise<RelayRestartDecision> {
  const state = await readProxyState(devflowDir);
  return state.ok && state.value.enabled ? (await describeSavedRelay(devflowDir, state.value)).decision : 'none';
}

/**
 * @D-RELAY-COLD-SWAP `devflow init` starts the refresh after it released its lock, so an old relay is swapped
 * without waiting for the next session. It starts nothing unless routing is on, the CLI is a trusted install, a swap
 * is due (the record allows an attempt) and no other swap holds a lock.
 */
export async function launchRefreshAfterInit(proxyEnabled: boolean, devflowDir: string, claudeDir: string,
  spawnRefresh?: SessionStartDeps['spawnRefresh'], trustedEntries: typeof recordTrustedEntries = recordTrustedEntries,
  readDecision: (devflowDir: string) => Promise<RelayRestartDecision> = readSwapDecision): Promise<'launched' | 'skipped' | 'failed'> {
  if (!proxyEnabled) return 'skipped';
  const { cliPath } = trustedEntries();
  if (cliPath === null) return 'skipped';
  try {
    const decision = await readDecision(devflowDir);
    if ((decision !== 'cold' && decision !== 'restart') || !canLaunchRelayUpgrade(devflowDir)) return 'skipped';
    launchProviderRefresh(cliPath, devflowDir, claudeDir, false, () => { /* The next session checks again. */ }, spawnRefresh, decision === 'cold');
    return 'launched';
  } catch {
    return 'failed';
  }
}

/** @D-REFRESH-RUNNER Read before launch. Recheck a notice under the publication lock. */
export async function runSessionStart(deps: SessionStartDeps = {}): Promise<0> {
  const devflowDir = deps.devflowDir ?? process.cwd();
  const log = (message: string) => (deps.log ?? logProxyDiagnostic)(devflowDir, message);
  const logFailure = () => log('[provider session start] Cannot launch provider refresh.');
  try {
    const state = await readProxyState(devflowDir);
    if (!state.ok || !state.value.enabled) return 0;
    const print = deps.print ?? (text => process.stdout.write(text));
    const { decision: skew, notice: upgradeNotice } = await describeSavedRelay(devflowDir, state.value);
    const refreshFree = () => peekProxyUpdateLock(devflowDir) === 'free' && peekDoctorMarker(devflowDir) === 'free';
    const handoverFree = () => canLaunchRelayUpgrade(devflowDir);
    // @D-RELAY-COLD-SWAP A cold swap starts the refresh like a handover. Both skip the throttle.
    const upgrade = (skew === 'restart' || skew === 'cold') && handoverFree();
    const swapPending = skew === 'restart' || skew === 'cold';
    let printed = false;
    const printLine = (text: string) => { print((printed ? '\n' : '') + text); printed = true; };
    const printUpgradeNotice = () => { if (upgradeNotice !== undefined) printLine(upgradeNotice); };
    if (skew === 'hint' || skew === 'wait' || (swapPending && !upgrade)) printUpgradeNotice();
    const snapshot = await (deps.readSnapshot ?? readProviderState)(devflowDir);
    if (snapshot.kind === 'invalid') await log(INVALID_SNAPSHOT);
    if (snapshot.kind === 'valid') {
      const { notice } = snapshot.value;
      if (notice != null) {
        const diagnostic = await showNotice(devflowDir, notice.occurrence, printLine);
        if (diagnostic !== null) await log(diagnostic);
      }
      if (!upgrade && isRefreshThrottled(snapshot.value) && peekProxySpawnLock(devflowDir) !== 'abandoned') return 0;
    }
    if (!refreshFree() || (upgrade && !handoverFree())) {
      if (upgrade) printUpgradeNotice();
      return 0;
    }
    const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
    const reportLaunchFailure = () => {
      if (upgrade) printUpgradeNotice();
      return logFailure();
    };
    try {
      launchProviderRefresh(cli, devflowDir, deps.claudeDir, true, () => { void reportLaunchFailure(); }, deps.spawnRefresh, skew === 'cold');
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
