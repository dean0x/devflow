import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { expect, it } from 'vitest';
import { ROOT, walkFiles } from '../helpers.js';

const SCRIPTS = 'src/assets/scripts';
const SETTINGS = 'src/targets/claude-code/templates/settings.json';
const PROXY = 'src/cli/commands/proxy.ts';
const MIN_DISTINCT_DEPENDENCIES = 20;

interface Site {
  owner: string;
  target: string;
}

// Shell paths are relative to the script directory. The JSON helper alias is
// shared by sourced files; all other script path aliases are local.
const SHELL_ROOT = /^(?:\$\{?[_A-Z]*SCRIPT_DIR\}?|\$_EDI_DIR|\$\{BASH_SOURCE\[0\]%\/\*\}|\$\(dirname "\$\{BASH_SOURCE\[0\]\}"\))\//;
const SHELL_PATH = '"(\\$\\(dirname "\\$\\{BASH_SOURCE\\[0\\]\\}"\\)/[^"\\n]+|[^"\\n]+)"';
const SHELL_ASSIGNMENT = new RegExp(`(?:^|[;\\s])([A-Za-z_][A-Za-z0-9_]*)=${SHELL_PATH}`, 'gm');
const SHELL_CALL = new RegExp(`(?:^|[;&(\\s])(?:source|\\.|node|bash|exec[ \\t]+bash)[ \\t]+${SHELL_PATH}`, 'gm');
const LOCAL_REQUIRE = /\brequire\(\s*(?:['"](\.{1,2}\/[^'"\n]+)['"]|(?:path\.)?(?:join|resolve)\(\s*__dirname,\s*['"]([^'"\n]+)['"]\s*\))\s*\)/g;

const source = (file: string): string => readFileSync(join(ROOT, file), 'utf8');
const relativeTarget = (owner: string, target: string): string => posix.join(posix.dirname(owner), target);
const shellCode = (text: string): string => text.replace(/^\s*#.*$/gm, '');
const shellPath = (path: string): string | undefined => {
  const root = SHELL_ROOT.exec(path);
  return root === null ? undefined : path.slice(root[0].length);
};

function shellSites(owner: string, raw: string, shared: ReadonlyMap<string, string>): Site[] {
  const text = shellCode(raw);
  const aliases = new Map(shared);
  for (const [, name, value] of text.matchAll(SHELL_ASSIGNMENT)) {
    const path = shellPath(value);
    if (path !== undefined) aliases.set(name, relativeTarget(owner, path));
  }
  return [...text.matchAll(SHELL_CALL)].flatMap(([, value]) => {
    const path = shellPath(value);
    const target = path !== undefined && !path.includes('$')
      ? relativeTarget(owner, path)
      : aliases.get(value.slice(1));
    return target === undefined ? [] : [{ owner, target }];
  });
}

function moduleSites(owner: string, text: string): Site[] {
  // These scripts use relative literal requires or path.join(__dirname, ...).
  const code = text.replace(/^\s*(?:\/\/|\*).*$/gm, '');
  return [...code.matchAll(LOCAL_REQUIRE)].map(([, relative, fromDir]) => ({
    owner,
    target: relativeTarget(owner, relative ?? fromDir),
  }));
}

function hookEntries(settings: string, proxy: string): Site[] {
  // The hook runner dispatches a name from settings, not a literal in the shell.
  const entries = [...settings.matchAll(/\/scripts\/hooks\/run-hook ([a-z0-9-]+)"/g)]
    .map(([, marker]) => ({ owner: SETTINGS, target: `${SCRIPTS}/hooks/${marker}` }));
  const proxyMarker = /\bconst PROXY_HOOK_MARKER = '([a-z0-9-]+)';/.exec(proxy)?.[1];
  if (proxyMarker === undefined) throw new Error('Cannot find the proxy hook marker');
  return [
    { owner: SETTINGS, target: `${SCRIPTS}/hooks/run-hook` },
    ...entries,
    { owner: PROXY, target: `${SCRIPTS}/hooks/${proxyMarker}` },
  ];
}

function missingSites(sites: readonly Site[], packaged: ReadonlySet<string>): string[] {
  // Init copies the compiled HUD next to the shipped launcher.
  const compiledHud = `${SCRIPTS}/hud/index.js`;
  const shippedPath = (target: string) => target === compiledHud ? 'dist/hud/index.js' : target;
  return sites.filter(site => !packaged.has(shippedPath(site.target))).map(site => `${site.owner} -> ${shippedPath(site.target)}`);
}

function packageFiles(): Set<string> {
  const output = execFileSync('npm', ['pack', '--dry-run', '--offline', '--ignore-scripts', '--json'], {
    cwd: ROOT, encoding: 'utf8', timeout: 45_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
  });
  const plan: unknown = JSON.parse(output);
  if (!Array.isArray(plan) || plan.length !== 1 || !Array.isArray(plan[0]?.files)) {
    throw new Error('Expected the file list of one package');
  }
  return new Set((plan[0].files as unknown[]).map(entry => {
    if (entry === null || typeof entry !== 'object' || !('path' in entry) || typeof entry.path !== 'string') {
      throw new Error('Expected a package file path');
    }
    return entry.path;
  }));
}

it('packs each local dependency that a shipped script sources, requires or starts', { timeout: 60_000 }, () => {
  const files = walkFiles(join(ROOT, SCRIPTS), file => /(?:\.cjs|\.sh|\/[^/.]+)$/.test(file));
  const parser = `${SCRIPTS}/hooks/json-parse`;
  const helper = /^_JSON_HELPER="(.*)"$/m.exec(source(parser))?.[1];
  const helperPath = helper === undefined ? undefined : shellPath(helper);
  if (helperPath === undefined) throw new Error('Cannot resolve the shared JSON helper');
  const shared = new Map([['_JSON_HELPER', relativeTarget(parser, helperPath)]]);
  const sites = files.flatMap(file => {
    const owner = posix.relative(ROOT, file);
    return owner.endsWith('.cjs') ? moduleSites(owner, source(owner)) : shellSites(owner, source(owner), shared);
  });
  sites.push(...hookEntries(source(SETTINGS), source(PROXY)));
  expect(new Set(sites.map(site => site.target)).size).toBeGreaterThanOrEqual(MIN_DISTINCT_DEPENDENCIES);
  const missing = missingSites(sites, packageFiles());
  expect(missing, `Script dependencies absent from the package:\n${missing.join('\n')}`).toHaveLength(0);
});

it('reports missing source, require and start targets', () => {
  const hook = `${SCRIPTS}/hooks/probe`;
  const script = `${SCRIPTS}/probe.cjs`;
  const sites = [
    ...shellSites(hook, 'source "$SCRIPT_DIR/not-packed"\nnode "$SCRIPT_DIR/../not-packed.cjs"\n', new Map()),
    ...moduleSites(script, "const missing = require('./also-not-packed.cjs');"),
  ];
  expect(missingSites(sites, new Set())).toEqual([
    `${hook} -> ${SCRIPTS}/hooks/not-packed`,
    `${hook} -> ${SCRIPTS}/not-packed.cjs`,
    `${script} -> ${SCRIPTS}/also-not-packed.cjs`,
  ]);
});
