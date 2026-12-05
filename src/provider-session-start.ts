import { spawn, type SpawnOptions } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { peekDoctorMarker } from './core/doctor-json.js';
import { isRefreshThrottled, readProviderState } from './core/provider-state-file.js';
import { logProxyDiagnostic, scrubChildEnv } from './core/proxy-log.js';
import { isProxyEnabled } from './core/proxy-state.js';
import { peekProxyUpdateLock } from './core/proxy-update-lock.js';

interface DetachedRefresh {
  once(event: 'error', listener: () => void): unknown;
  unref(): void;
}

export interface SessionStartDeps {
  readonly devflowDir?: string;
  readonly claudeDir?: string;
  readonly spawnRefresh?: (file: string, args: readonly string[], opts: SpawnOptions) => DetachedRefresh;
  readonly log?: typeof logProxyDiagnostic;
}

/** @D-REFRESH-RUNNER Read once and launch only an eligible detached refresh. */
export async function runSessionStart(deps: SessionStartDeps = {}): Promise<0> {
  const devflowDir = deps.devflowDir ?? process.cwd();
  const logFailure = () => (deps.log ?? logProxyDiagnostic)(devflowDir, '[provider session start] Cannot launch provider refresh.');
  try {
    if (!(await isProxyEnabled(devflowDir))) return 0;
    const snapshot = readProviderState(devflowDir);
    if (snapshot.kind === 'valid' && isRefreshThrottled(snapshot.value)) return 0;
    if (peekProxyUpdateLock(devflowDir) !== 'free' || peekDoctorMarker(devflowDir) !== 'free') return 0;
    const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
    const root = deps.claudeDir;
    const args = [cli, 'proxy', '--refresh-state', '--if-stale'];
    if (root !== undefined && isAbsolute(root)) args.push('--claude-config-dir', resolve(root));
    const child = (deps.spawnRefresh ?? spawn)(process.execPath, args, {
      cwd: devflowDir, stdio: 'ignore', detached: true, env: scrubChildEnv(),
    });
    child.once('error', () => { void logFailure(); });
    child.unref();
  } catch {
    await logFailure();
  }
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runSessionStart({ claudeDir: process.argv[2] });
}
