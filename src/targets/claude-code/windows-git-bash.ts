import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { win32 } from 'node:path';
import { describeEchoedValue } from '../../core/echo-value.js';
import { escapeName } from './install-backup.js';

const describeHome = (value: unknown): string => typeof value === 'string' ? escapeName(value) : describeEchoedValue(value);
type HomeCheck = { readonly ok: true; readonly value: string | undefined }
  | { readonly ok: false; readonly error: string };

export interface WindowsGitBashIO {
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly execPath: string;
  readonly isFile: (path: string) => boolean;
  readonly realDirectory: (path: string) => string | undefined;
  readonly start: (file: string, args: string[], options: SpawnSyncOptionsWithStringEncoding) =>
    Pick<SpawnSyncReturns<string>, 'stdout' | 'status' | 'error'>;
}

const BASH_PATH = 'CLAUDE_CODE_GIT_BASH_PATH';
const BASH_HELP = `Install Git for Windows or set ${BASH_PATH} to its bash.exe.`;
const HOME_CHECK = `command node --version >/dev/null || exit 127
exec "$1" -p 'JSON.stringify(process.argv[1])' -- "$HOME"`;

function absoluteWindowsPath(file: string): boolean {
  return win32.isAbsolute(file) && win32.parse(file).root.length > 1;
}

function findGitBash(env: ReadonlyMap<string, string | undefined>, isFile: WindowsGitBashIO['isFile']): string | undefined {
  const configured = env.get(BASH_PATH);
  if (configured && absoluteWindowsPath(configured) && isFile(configured)) return configured;
  for (const name of ['PROGRAMW6432', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA']) {
    const dir = env.get(name);
    if (!dir || !absoluteWindowsPath(dir)) continue;
    const programs = name === 'LOCALAPPDATA' ? win32.join(dir, 'Programs') : dir;
    const bash = win32.join(programs, 'Git', 'bin', 'bash.exe');
    if (isFile(bash)) return bash;
  }
  for (const entry of (env.get('PATH') ?? '').split(win32.delimiter)) {
    const dir = win32.normalize(entry.replace(/^"([^"]*)"$/, '$1'));
    if (!absoluteWindowsPath(dir) || !/^(?:cmd|bin)$/i.test(win32.basename(dir))) continue;
    if (!isFile(win32.join(dir, 'git.exe'))) continue;
    const bash = win32.join(dir, '..', 'bin', 'bash.exe');
    if (isFile(bash)) return bash;
    if (/^mingw64$/i.test(win32.basename(win32.dirname(dir))) && /^bin$/i.test(win32.basename(dir))) {
      const gitBash = win32.join(dir, '..', '..', 'bin', 'bash.exe');
      if (isFile(gitBash)) return gitBash;
    }
  }
  return undefined;
}

export function checkWindowsGitBash(home: string, io: WindowsGitBashIO = {
  env: process.env,
  execPath: process.execPath,
  isFile: file => {
    try { return statSync(file).isFile(); } catch { return false; }
  },
  realDirectory: file => {
    try { return statSync(file).isDirectory() ? realpathSync.native(file) : undefined; } catch { return undefined; }
  },
  start: spawnSync,
}): HomeCheck {
  const env = new Map(Object.entries(io.env).map(([key, value]) => [key.toUpperCase(), value]));
  const bash = findGitBash(env, io.isFile);
  if (!bash) return { ok: false, error: `Git Bash was not found. ${BASH_HELP}` };

  // Non-login Bash can still read BASH_ENV. The check must use the inherited home.
  const childEnv = Object.fromEntries(Object.entries(io.env).filter(([key]) => key.toUpperCase() !== 'BASH_ENV'));
  const probe = io.start(bash, ['--noprofile', '--norc', '-c', HOME_CHECK, 'devflow', io.execPath.replace(/\\/g, '/')], {
    env: childEnv, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024,
  });
  if (probe.error && 'code' in probe.error && probe.error.code === 'ETIMEDOUT') {
    return { ok: true, value: 'Git Bash could not check the home folder in 30 seconds.' };
  }
  if (probe.error) return { ok: false, error: `Git Bash could not start. ${BASH_HELP}` };
  if (probe.status === 127) {
    return { ok: false, error: 'Git Bash could not start Node.js. Put Node.js on PATH and run init again.' };
  }
  if (probe.status !== 0) return { ok: false, error: `Git Bash could not check the home folder. ${BASH_HELP}` };

  let bashHome: unknown;
  try { bashHome = JSON.parse(probe.stdout); } catch { /* Report an unusable home below. */ }
  const gitHome = typeof bashHome === 'string' && absoluteWindowsPath(bashHome) ? io.realDirectory(bashHome) : undefined;
  // Git Bash does not convert script paths with an apostrophe for Windows Node.js.
  if (!gitHome || gitHome.includes("'")) {
    return { ok: false, error: `Git Bash cannot use this home folder: ${describeHome(bashHome)}. Set HOME to an existing Windows folder without an apostrophe that matches USERPROFILE.` };
  }

  const initHome = absoluteWindowsPath(home) ? io.realDirectory(home)?.toLowerCase() : undefined;
  const profile = env.get('USERPROFILE');
  const profileHome = profile && absoluteWindowsPath(profile) ? io.realDirectory(profile)?.toLowerCase() : undefined;
  if (gitHome.toLowerCase() !== initHome || (profile && profileHome !== initHome)) {
    return { ok: false, error: `Init uses ${describeHome(home)}. Git Bash uses ${describeHome(bashHome)}. USERPROFILE is ${describeHome(profile)}. Set HOME and USERPROFILE to the same folder, then run init again.` };
  }
  return { ok: true, value: undefined };
}
