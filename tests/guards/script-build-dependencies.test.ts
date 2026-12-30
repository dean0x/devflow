import { readFileSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { expect, it } from 'vitest';
import { ROOT, walkFiles } from '../helpers.js';
import { getPackFiles } from '../packaging-helpers.js';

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

// A static or dynamic ES import of a relative literal path.
const ES_IMPORT = /(?:^\s*(?:import|export)\s+(?:[^'"\n]*?\sfrom\s+)?|\bimport\(\s*)['"](\.{1,2}\/[^'"\n]+)['"]/gm;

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
  const required = [...code.matchAll(LOCAL_REQUIRE)].map(([, relative, fromDir]) => relative ?? fromDir);
  const imported = [...code.matchAll(ES_IMPORT)].map(([, specifier]) => specifier);
  return [...required, ...imported].map(target => ({ owner, target: relativeTarget(owner, target) }));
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

it('packs each local dependency that a shipped script sources, imports, requires or starts', { timeout: 60_000 }, () => {
  const files = walkFiles(join(ROOT, SCRIPTS), file => /(?:\.cjs|\.mjs|\.sh|\/[^/.]+)$/.test(file));
  const parser = `${SCRIPTS}/hooks/json-parse`;
  const helper = /^_JSON_HELPER="(.*)"$/m.exec(source(parser))?.[1];
  const helperPath = helper === undefined ? undefined : shellPath(helper);
  if (helperPath === undefined) throw new Error('Cannot resolve the shared JSON helper');
  const shared = new Map([['_JSON_HELPER', relativeTarget(parser, helperPath)]]);
  const sites = files.flatMap(file => {
    const owner = relative(ROOT, file).split(sep).join('/');
    return /\.[cm]js$/.test(owner) ? moduleSites(owner, source(owner)) : shellSites(owner, source(owner), shared);
  });
  sites.push(...hookEntries(source(SETTINGS), source(PROXY)));
  expect(new Set(sites.map(site => site.target)).size).toBeGreaterThanOrEqual(MIN_DISTINCT_DEPENDENCIES);
  const missing = missingSites(sites, new Set(getPackFiles()));
  expect(missing, `Script dependencies absent from the package:\n${missing.join('\n')}`).toHaveLength(0);
});

it('reports missing source, import, require and start targets', () => {
  const hook = `${SCRIPTS}/hooks/probe`;
  const script = `${SCRIPTS}/probe.cjs`;
  const sites = [
    ...shellSites(hook, 'source "$SCRIPT_DIR/not-packed"\nnode "$SCRIPT_DIR/../not-packed.cjs"\n', new Map()),
    ...moduleSites(script, "const missing = require('./also-not-packed.cjs');"),
    ...moduleSites(`${SCRIPTS}/probe.mjs`, [
      "import first from './lib/not-packed-default.cjs';",
      "import './lib/not-packed-bare.mjs';",
      "await import('./not-packed-dynamic.mjs');",
    ].join('\n')),
  ];
  expect(missingSites(sites, new Set())).toEqual([
    `${hook} -> ${SCRIPTS}/hooks/not-packed`,
    `${hook} -> ${SCRIPTS}/not-packed.cjs`,
    `${script} -> ${SCRIPTS}/also-not-packed.cjs`,
    `${SCRIPTS}/probe.mjs -> ${SCRIPTS}/lib/not-packed-default.cjs`,
    `${SCRIPTS}/probe.mjs -> ${SCRIPTS}/lib/not-packed-bare.mjs`,
    `${SCRIPTS}/probe.mjs -> ${SCRIPTS}/not-packed-dynamic.mjs`,
  ]);
});
