import { join } from 'node:path';
import { writeFileAtomicExclusive } from './fs-atomic.js';
import { logProxyDiagnostic } from './proxy-log.js';
import { withProxySpawnLock, type ProxyUpdateLock } from './proxy-update-lock.js';
import { readOwnFileSync } from './read-own-file.js';
import { verifyRelayIdentity } from './relay-identity.js';
import { proveListeningRelay, RELAY_PID_POLICY, realResolveListeningPid, realWorksInFolder } from './relay-ownership.js';

/**
 * @D-RELAY-RECORD-REPAIR Return the PID of a relay on the port that Devflow started, or null. Read only.
 * The health reply names a relay, but not who started it. A user can start one by hand, and a second HOME can use
 * the same port. Devflow starts each detached relay in its own folder, so the working folder must match too.
 * The identity proof comes last, so it also covers a change of the listener during the folder check.
 */
export async function findStartedRelay(devflowDir: string, port: number): Promise<number | null> {
  // Most ports have no relay. Then no process lookup is necessary.
  if (!(await verifyRelayIdentity(port)).ok) return null;
  const pid = await realResolveListeningPid(port);
  if (pid === null || !await realWorksInFolder(pid, devflowDir)) return null;
  const owner = await proveListeningRelay(pid, port);
  return owner.ok && owner.value.kind === 'bound' ? pid : null;
}

/**
 * @D-RELAY-RECORD-REPAIR Write the PID record of a relay that Devflow started, if there is no record.
 * Never replace a record, also not an unreadable one. The spawn lock keeps out a relay start of the hook.
 * The record holds only the PID: nothing here proves which config the relay reads.
 */
export async function restoreRelayPidRecord(handle: ProxyUpdateLock, port: number): Promise<'restored' | 'unchanged'> {
  const { devflowDir } = handle;
  const pidPath = join(devflowDir, 'proxy.pid');
  const absent = () => readOwnFileSync(pidPath, RELAY_PID_POLICY).kind === 'absent';
  if (!absent()) return 'unchanged';
  const restored = await withProxySpawnLock(handle, async stillHeld => {
    const pid = await findStartedRelay(devflowDir, port);
    return pid !== null && await writeFileAtomicExclusive(pidPath, `${pid}\n`, { exactMode: 0o600 }, () => stillHeld() && absent())
      .catch(() => false);
  });
  if (!restored.ok || !restored.value) return 'unchanged';
  await logProxyDiagnostic(devflowDir, '[relay record] Restored the PID record of the running relay.');
  return 'restored';
}
