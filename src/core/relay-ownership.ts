import { spawn as cpSpawn } from 'child_process';
import { statSync } from 'fs';
import { readOwnFileSync } from './read-own-file.js';
import type { Result } from './proxy-state.js';
import { parseRelayPid, RELAY_PID_POLICY } from './relay-facts.js';
import { verifyRelayIdentity } from './relay-identity.js';
export { parseRelayPid, RELAY_PID_POLICY } from './relay-facts.js';

const LISTENER_PID_POLL_DEADLINE_MS = 2_000;

/**
 * @D-EFR-5 Resolve one PID for the TCP listener on a validated port.
 * Return null if the platform or probe cannot prove a single listening PID.
 */
export async function realResolveListeningPid(port: number, budgetMs = LISTENER_PID_POLL_DEADLINE_MS): Promise<number | null> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    return null;
  }
  return new Promise<number | null>((resolve) => {
    // SEC: fixed argument list — port is a validated integer (1-65535).
    const proc = cpSpawn('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let stdout: string | undefined = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      if (stdout !== undefined) stdout = stdout.length + chunk.length <= 32 ? stdout + chunk.toString() : undefined;
    });
    // The deadline limits Devflow's wait for evidence, not the life of the probe.
    const timer = setTimeout(() => {
      proc.stdout.destroy();
      proc.unref();
      proc.removeListener('close', onClose);
      resolve(null);
    }, Math.min(budgetMs, LISTENER_PID_POLL_DEADLINE_MS));
    const finish = (pid: number | null): void => {
      clearTimeout(timer);
      resolve(pid);
    };
    const onClose = (code: number | null): void => {
      const text = stdout?.trim() ?? '';
      const pid = code === 0 && /^[1-9][0-9]{0,9}$/.test(text) ? Number(text) : 0;
      finish(pid > 0 && pid <= 0x7fffffff ? pid : null);
    };
    proc.once('error', () => finish(null));
    proc.once('close', onClose);
  });
}

/** Read the relay PID. Return null if the record has no usable PID. */
export async function readPidFile(pidPath: string): Promise<number | null> {
  const file = readOwnFileSync(pidPath, RELAY_PID_POLICY);
  return file.kind === 'ok' ? parseRelayPid(file.bytes) : null;
}

export function relayStartRecord(pid: number, configPath: string): string {
  return `${pid}\n${JSON.stringify(configPath)}\n`;
}

type OwnedRelay =
  | { readonly kind: 'port-owner'; readonly pid: number }
  | { readonly kind: 'bound'; readonly pid: number; readonly nonce: string; readonly version: string };

type RelayOwnershipError = 'no-pid' | 'dead-pid' | 'identity-unconfirmed';

/**
 * @D-RELAY-SKEW Bind the health reply to the recorded listener before use.
 * Disable checks for a dead PID so it can remove a stale record.
 * For handover, the live socket owner proves liveness without a signal probe.
 */
export async function proveOwnedRelay(
  pidPath: string,
  port: number,
  resolveListeningPid: (port: number) => Promise<number | null> = realResolveListeningPid,
  liveness: 'check-pid' | 'listener-only' = 'check-pid',
): Promise<Result<OwnedRelay, RelayOwnershipError>> {
  const pid = await readPidFile(pidPath);
  if (pid === null) return { ok: false, error: 'no-pid' };

  if (liveness === 'check-pid') {
    try {
      process.kill(pid, 0);
    } catch {
      return { ok: false, error: 'dead-pid' };
    }
  }

  return proveListeningRelay(pid, port, resolveListeningPid);
}

/** The proof without a record: this PID holds the port and the relay answers there. */
export async function proveListeningRelay(
  pid: number,
  port: number,
  resolveListeningPid: (port: number) => Promise<number | null> = realResolveListeningPid,
): Promise<Result<OwnedRelay, 'identity-unconfirmed'>> {
  const identity = await verifyRelayIdentity(port);
  if (!identity.ok || await resolveListeningPid(port) !== pid) {
    return { ok: false, error: 'identity-unconfirmed' };
  }
  const { pid: healthPid, nonce, version, relayClass } = identity.value;
  if (healthPid === pid && nonce !== undefined && version !== null && (relayClass === 'capable' || relayClass === 'identity')) {
    return { ok: true, value: { kind: 'bound', pid, nonce, version } };
  }
  return { ok: true, value: { kind: 'port-owner', pid } };
}

const CONNECTION_OUTPUT_CAP_BYTES = 256 * 1024;
const CONNECTION_COUNT_DEADLINE_MS = 5_000;
/** lsof-unavailable: no usable lsof output. no-listener: lsof ran for the PID and shows no LISTEN entry for the port. */
export type ConnectionCount = Result<number, 'lsof-unavailable' | 'no-listener'>;
/** timedOut: lsof missed its deadline. That is no evidence of a fault, only of a slow machine. */
export type LsofRun = { readonly code: number | null; readonly stdout: string; readonly overflow: boolean; readonly timedOut?: boolean };
/** A poll that cannot prove the relay idle counts as busy. */
const BUSY: ConnectionCount = { ok: true, value: Number.POSITIVE_INFINITY };

function localPort(name: string): number | null {
  const match = /:([0-9]{1,5})$/.exec(name.split('->', 1)[0] ?? '');
  return match?.[1] === undefined ? null : Number(match[1]);
}

/**
 * @D-RELAY-COLD-SWAP Count the ESTABLISHED inbound connections in lsof field output (-FfnT).
 * An inbound connection has the relay port as its local side. The output must also hold the LISTEN entry
 * for that port: it proves that lsof works and that the PID owns the port. Output for the right PID without that
 * entry is no-listener. Any other output is a failure.
 */
export function parseRelayConnections(stdout: string, pid: number, port: number): ConnectionCount {
  const failed: ConnectionCount = { ok: false, error: 'lsof-unavailable' };
  let listening = false;
  let sawPid = false;
  let established = 0;
  let name: string | undefined;
  let state: string | undefined;
  const flush = (): void => {
    if (name !== undefined && state !== undefined && localPort(name) === port) {
      if (state === 'LISTEN') listening = true;
      else if (state === 'ESTABLISHED') established++;
    }
    name = undefined;
    state = undefined;
  };
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) {
      if (line !== `p${pid}`) return failed;
      sawPid = true;
    } else if (line.startsWith('f')) {
      flush();
    } else if (line.startsWith('n')) {
      // Each file has one name. Linux lsof can omit the f line, so a new name also starts a new file.
      if (name !== undefined) flush();
      name = line.slice(1);
    } else if (line.startsWith('TST=')) {
      state = line.slice('TST='.length);
    }
  }
  flush();
  if (listening) return { ok: true, value: established };
  return sawPid ? { ok: false, error: 'no-listener' } : failed;
}

const CONNECTION_FIELDS = ['-iTCP', '-FfnT'] as const;
const FOLDER_FIELDS = ['-d', 'cwd', '-FDi'] as const;

/** Run lsof with a fixed argument list. Return undefined for a spawn error. A missed deadline gives timedOut. */
export function realRunLsof(pid: number, deadlineMs = CONNECTION_COUNT_DEADLINE_MS,
  fields: typeof CONNECTION_FIELDS | typeof FOLDER_FIELDS = CONNECTION_FIELDS): Promise<LsofRun | undefined> {
  return new Promise(resolve => {
    // SEC: fixed argument list. The PID is a validated integer.
    const proc = cpSpawn('lsof', ['-nP', '-a', '-p', String(pid), ...fields], { stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    let overflow = false;
    let settled = false;
    const settle = (run: LsofRun | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(run);
    };
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch { /* The probe already ended. */ }
      proc.stdout.destroy();
      settle({ code: null, stdout: '', overflow: false, timedOut: true });
    }, deadlineMs);
    proc.stdout.on('data', (chunk: Buffer) => {
      if (overflow) return;
      if (stdout.length + chunk.length > CONNECTION_OUTPUT_CAP_BYTES) {
        overflow = true;
        try { proc.kill('SIGKILL'); } catch { /* The probe already ended. */ }
        proc.stdout.destroy();
        settle({ code: null, stdout: '', overflow: true });
        return;
      }
      stdout += chunk.toString();
    });
    proc.once('error', () => settle(undefined));
    proc.once('close', code => settle({ code, stdout, overflow }));
  });
}

/**
 * @D-RELAY-COLD-SWAP Count the open inbound connections of one relay process. More output than the cap
 * means many connections, so it counts as busy. A missed lsof deadline also counts as busy: it proves no fault.
 * A missing lsof, a failed exit, a PID mismatch or no LISTEN entry for the port is a failure, and the caller
 * must not stop the relay.
 */
export async function realCountRelayConnections(
  pid: number, port: number, run: (pid: number) => Promise<LsofRun | undefined> = realRunLsof,
): Promise<ConnectionCount> {
  const failed: ConnectionCount = { ok: false, error: 'lsof-unavailable' };
  if (process.platform !== 'darwin' && process.platform !== 'linux') return failed;
  if (!Number.isInteger(pid) || pid < 1 || pid > 0x7fff_ffff || !Number.isInteger(port) || port < 1 || port > 65535) return failed;
  const output = await run(pid);
  if (output === undefined) return failed;
  if (output.overflow || output.timedOut === true) return BUSY;
  return output.code === 0 ? parseRelayConnections(output.stdout, pid, port) : failed;
}

/**
 * @D-RELAY-RECORD-REPAIR Compare the working folder of a process with a folder on disk.
 * Device and inode make the match exact, so a link or a new folder at the same path gives no false match.
 */
export async function realWorksInFolder(
  pid: number, folder: string,
  run: (pid: number) => Promise<LsofRun | undefined> = id => realRunLsof(id, LISTENER_PID_POLL_DEADLINE_MS, FOLDER_FIELDS),
): Promise<boolean> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return false;
  const output = await run(pid);
  if (output === undefined || output.code !== 0 || output.overflow) return false;
  const match = /^p([0-9]+)\n(?:fcwd\n)?D0x([0-9a-f]+)\ni([0-9]+)\n?$/.exec(output.stdout);
  if (match?.[1] !== String(pid) || match[2] === undefined || match[3] === undefined) return false;
  try {
    const { dev, ino } = statSync(folder, { bigint: true });
    return dev === BigInt(`0x${match[2]}`) && ino === BigInt(match[3]);
  } catch {
    return false;
  }
}
