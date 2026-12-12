import { spawn as cpSpawn } from 'child_process';
import { promises as fs } from 'fs';
import type { Result } from './proxy-state.js';
import { verifyRelayIdentity } from './relay-identity.js';

const LISTENER_PID_POLL_DEADLINE_MS = 2_000;

/**
 * @D-EFR-5 Resolve one PID for the TCP listener on a validated port.
 * Return null if the platform or probe cannot prove a single listening PID.
 */
export async function realResolveListeningPid(port: number): Promise<number | null> {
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
    }, LISTENER_PID_POLL_DEADLINE_MS);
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
  try {
    const pidStr = await fs.readFile(pidPath, 'utf-8');
    const pid = parseInt(pidStr.trim(), 10);
    return !isNaN(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

type OwnedRelay =
  | { readonly kind: 'port-owner'; readonly pid: number }
  | { readonly kind: 'bound'; readonly pid: number; readonly nonce: string; readonly version: string };

type RelayOwnershipError = 'no-pid' | 'dead-pid' | 'identity-unconfirmed';

/**
 * @D-RELAY-SKEW Bind the health reply to the recorded listener before use.
 * Disable can use the port owner alone. A handover needs the bound identity.
 */
export async function proveOwnedRelay(
  pidPath: string,
  port: number,
  resolveListeningPid: (port: number) => Promise<number | null> = realResolveListeningPid,
): Promise<Result<OwnedRelay, RelayOwnershipError>> {
  const pid = await readPidFile(pidPath);
  if (pid === null) return { ok: false, error: 'no-pid' };

  try {
    process.kill(pid, 0);
  } catch {
    return { ok: false, error: 'dead-pid' };
  }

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
