/**
 * no-system-managed-spawn — no test file spawns the CLI into the managed-settings
 * removal without the shared skip guard (#406, D-TESTS-NO-SYSTEM-MANAGED in
 * tests/helpers/managed-settings.ts).
 *
 * `init --security none` and `security --disable` strip the Devflow deny list
 * from the platform managed-settings file, an absolute system path no sandboxed
 * HOME redirects, with a direct write or unlink before any TTY or sudo step. On
 * a root run, or a machine whose managed file or directory is writable, a test
 * spawning either would silently rewrite or delete that machine's real file.
 *
 * Check each subprocess argument vector that names the built CLI for sandboxEnv.
 * Init, uninstall and security must also use the preload at the launch site.
 * The separate in-process check still looks for the removal flags and the skip guard.
 */

import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import ts from 'typescript';

import { ROOT, walkFiles, type CorpusEntry } from '../helpers.js';
import { managedSettingsWritable, systemManagedSettingsAtRisk } from '../helpers/managed-settings.js';

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

/** The CLI arguments that reach the managed-settings removal, as quoted tokens. */
const MANAGED_REMOVAL_ARGS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: '--security none', pattern: /(['"`])--security\1\s*,\s*(['"`])none\2/ },
  { name: '--security=none', pattern: /(['"`])--security=none\1/ },
  { name: 'security --disable', pattern: /(['"`])security\1\s*,\s*(['"`])--disable\2/ },
];

/** The shared guard helper, imported from its one module. */
const GUARD_IMPORT = /import\s*\{[^}]*\bsystemManagedSettingsAtRisk\b[^}]*\}\s*from\s*(['"])[^'"]*\/helpers\/managed-settings\.js\1/;
/** A test or suite declared under the guard. */
const GUARD_SKIP = /\.skipIf\(\s*systemManagedSettingsAtRisk\(\)\s*\)/;
const PRELOAD_IMPORT = /import\s*\{[^}]*\bmanagedCliArgs\b[^}]*\}\s*from\s*(['"])(?:\.\.?\/)+helpers\.js\1/;
const SANDBOX_IMPORT = /import\s*\{[^}]*\bsandboxEnv\b[^}]*\}\s*from\s*(['"])(?:\.\.?\/)+helpers\.js\1/;
const SNAPSHOT_IMPORT = /import\s*\{[^}]*\bsandboxChildEnv\b[^}]*\}\s*from\s*(['"])(?:\.\.?\/)+install-snapshot-helpers\.js\1/;

// This probe supplies two envs on purpose to test the worker's redirect filter.
const ISOLATION_PROBE = {
  path: 'tests/setup/isolate-env.test.ts',
  call: 'spawnSync(process.execPath, managedCliArgs([CLI, ...INIT_ARGS]), {',
};

const MANAGED_COMMANDS: ReadonlySet<string> = new Set(['init', 'uninstall', 'security']);

interface CliStart {
  line: number;
  command: string | undefined;
  preloaded: boolean;
  sandboxed?: boolean;
  viaSpread?: boolean;
  call: string;
}

/** The shell fixture changes its shell after it creates the sandbox. No other override is implicit. */
function isShellUpdate(value: ts.Expression, name: string): boolean {
  if (!ts.isObjectLiteralExpression(value) || value.properties.length !== 2) return false;
  const [base, update] = value.properties;
  return ts.isSpreadAssignment(base) && ts.isIdentifier(base.expression) && base.expression.text === name &&
    ts.isPropertyAssignment(update) && ts.isIdentifier(update.name) &&
    (update.name.text === 'SHELL' || update.name.text === 'CLAUDE_CODE_SHELL');
}

/** Check the final env at the call site, including updates to a shared env variable. */
function sandboxCheck(
  entry: CorpusEntry,
  source: ts.SourceFile,
  writes: ReadonlyMap<string, readonly ts.Expression[]>,
  returns: ReadonlyMap<string, { value: ts.Expression; parameters: readonly ts.ParameterDeclaration[] }>,
  resolve: (input: ts.Expression | undefined) => ts.Expression | undefined,
) {
  const hasSandbox = SANDBOX_IMPORT.test(entry.content);
  const hasSnapshot = SNAPSHOT_IMPORT.test(entry.content);
  const safeExtras = (input: ts.Expression | undefined, defaults: readonly string[] = [], hops = 0): boolean => {
    if (!input) return true;
    if (hops >= 8) return false;
    const node = resolve(input);
    if (!node) return false;
    if (ts.isIdentifier(node)) return defaults.includes(node.text);
    if (ts.isConditionalExpression(node)) {
      return safeExtras(node.whenTrue, defaults, hops + 1) && safeExtras(node.whenFalse, defaults, hops + 1);
    }
    return ts.isObjectLiteralExpression(node) && node.properties.every(property => {
      if (ts.isSpreadAssignment(property)) return safeExtras(property.expression, defaults, hops + 1);
      const key = property.name;
      return !key || (!ts.isComputedPropertyName(key) && !/^['"]?(?:HOME|USERPROFILE)['"]?$/i.test(key.getText(source)));
    });
  };
  const fromSandbox = (node: ts.Expression | undefined, hops = 0, defaults: readonly string[] = []): boolean => {
    if (!node || hops >= 8) return false;
    if (ts.isIdentifier(node)) {
      const assigned = writes.get(node.text) ?? [];
      const bases = assigned.filter(value => !isShellUpdate(value, node.text));
      return bases.length > 0 && bases.every(value => fromSandbox(value, hops + 1, defaults));
    }
    if (!ts.isCallExpression(node)) return false;
    const name = node.expression.getText(source);
    if ((hasSandbox && name === 'sandboxEnv') || (hasSnapshot && name === 'sandboxChildEnv')) {
      return safeExtras(node.arguments[1], defaults);
    }
    const helper = returns.get(name);
    if (!helper) return false;
    // Follow only a helper's named parameters with fixture-object defaults.
    const checked = helper.parameters.flatMap((param, index) =>
      ts.isIdentifier(param.name) && param.initializer && safeExtras(node.arguments[index] ?? param.initializer)
        ? [param.name.text] : []);
    return fromSandbox(helper.value, hops + 1, checked);
  };
  return (arg: ts.Expression | undefined): boolean => {
    const options = resolve(arg);
    if (!options || !ts.isObjectLiteralExpression(options)) return false;
    for (const property of [...options.properties].reverse()) {
      // A spread or a computed key can replace the env given above it.
      if (ts.isSpreadAssignment(property) || (property.name && ts.isComputedPropertyName(property.name))) return false;
      if (property.name?.getText(source).replace(/^['"]|['"]$/g, '') !== 'env') continue;
      if (ts.isShorthandPropertyAssignment(property)) return fromSandbox(property.name);
      return ts.isPropertyAssignment(property) && fromSandbox(property.initializer);
    }
    return false;
  };
}

/** Match argument vectors at their use site, not the presence of a preload elsewhere. */
function collectCliStarts(entry: CorpusEntry): CliStart[] {
  if (!/\brequireBuiltCli\b|\bcli\.js\b/.test(entry.content)) return [];
  const source = ts.createSourceFile(entry.path, entry.content, ts.ScriptTarget.Latest, true);
  const values = new Map<string, ts.Expression>();
  const writes = new Map<string, ts.Expression[]>();
  const returns = new Map<string, { value: ts.Expression; parameters: readonly ts.ParameterDeclaration[] }>();
  const calls: ts.CallExpression[] = [];
  const found: CliStart[] = [];
  const record = (name: string, value: ts.Expression, isDefault = false): void => {
    if (!isDefault) values.set(name, value);
    const assigned = writes.get(name);
    if (assigned) assigned.push(value);
    else writes.set(name, [value]);
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isVariableDeclaration(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name) && node.initializer) {
      record(node.name.text, node.initializer);
      const value = node.initializer;
      if (ts.isArrowFunction(value) && !ts.isBlock(value.body)) {
        returns.set(node.name.text, { value: value.body, parameters: value.parameters });
      }
    }
    if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.initializer) {
      record(node.name.text, node.initializer, true);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = node.left;
      if (ts.isIdentifier(left)) record(left.text, node.right);
      if (ts.isObjectLiteralExpression(left)) {
        for (const property of left.properties) {
          if (ts.isShorthandPropertyAssignment(property) && property.objectAssignmentInitializer) {
            record(property.name.text, property.objectAssignmentInitializer);
          }
        }
      }
      if ((ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) && ts.isIdentifier(left.expression)) {
        // A field update after sandboxEnv can redirect the launch. Reject that variable as an env.
        writes.set(left.expression.text, [left]);
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      const statement = node.body.statements.at(-1);
      if (statement && ts.isReturnStatement(statement) && statement.expression) {
        returns.set(node.name.text, { value: statement.expression, parameters: node.parameters });
      }
    }
    if (ts.isCallExpression(node)) calls.push(node);
    if (ts.isNoSubstitutionTemplateLiteral(node)) {
      // Some tests write a subprocess entry point as a script literal.
      const entry = /^\s*(?:await )?(?:import|require)\(['"][^'"\n]*dist[/\\]cli\.js['"]\);?/m.exec(node.text);
      if (entry) found.push({
        line: source.getLineAndCharacterOfPosition(node.getStart(source) + 1 + entry.index).line + 1,
        command: undefined, preloaded: false, call: entry[0].trim(),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  const text = (node: ts.Expression | undefined): string | undefined =>
    node && ts.isStringLiteralLike(node) ? node.text : undefined;
  const resolve = (node: ts.Expression | undefined): ts.Expression | undefined => {
    for (let hop = 0; node && hop < 8; hop++) {
      if (ts.isIdentifier(node) && values.has(node.text)) node = values.get(node.text);
      else if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression;
      else break;
    }
    return node;
  };
  const isCli = (value: ts.Expression): boolean => {
    const node = resolve(value);
    if (!node) return false;
    if (/(?:^|[/\\])dist[/\\]cli\.js$/.test(text(node) ?? '')) return true;
    if (!ts.isCallExpression(node)) return false;
    const builder = node.expression.getText(source);
    return builder === 'requireBuiltCli' ||
      (/^(?:path\.)?(?:join|resolve)$/.test(builder) &&
        (node.arguments.some(arg => /(?:^|[/\\])dist[/\\]cli\.js$/.test(text(arg) ?? '')) ||
          (text(node.arguments.at(-1)) === 'cli.js' && node.arguments.some(arg => text(arg) === 'dist'))));
  };
  const hasPreload = PRELOAD_IMPORT.test(entry.content);
  const preloadArg = (node: ts.Expression | undefined): ts.Expression | undefined =>
    hasPreload && node && ts.isCallExpression(node) && node.expression.getText(source) === 'managedCliArgs'
      ? node.arguments[0] : undefined;
  const sandboxedOptions = sandboxCheck(entry, source, writes, returns, resolve);
  const childApi = /(?:^|\.)(?:spawn|spawnSync|fork|exec|execSync|execFile|execFileSync)$/;
  const forwarding = new Map<string, { preloaded: boolean; sandboxed: boolean }>();
  for (const call of calls) {
    if (!childApi.test(call.expression.getText(source))) continue;
    const inner = preloadArg(resolve(call.arguments[1]));
    const parameter = resolve(inner ?? call.arguments[1]);
    if (!parameter || !ts.isIdentifier(parameter)) continue;
    for (let owner: ts.Node | undefined = call.parent; owner && owner !== source; owner = owner.parent) {
      if (!ts.isFunctionLike(owner)) continue;
      if (ts.isFunctionDeclaration(owner) && owner.name && owner.parameters[0]?.name.getText(source) === parameter.text) {
        const prior = forwarding.get(owner.name.text);
        forwarding.set(owner.name.text, {
          preloaded: inner !== undefined && prior?.preloaded !== false,
          sandboxed: sandboxedOptions(call.arguments[2]) && prior?.sandboxed !== false,
        });
      }
      break;
    }
  }

  for (const call of calls) {
    const callee = call.expression.getText(source);
    if ((hasPreload && callee === 'managedCliArgs') || callee.startsWith('expect(')) continue;
    const add = (command: string | undefined, preloaded: boolean, sandboxed = false, viaSpread = false) => found.push({
      line: source.getLineAndCharacterOfPosition(call.getStart(source)).line + 1,
      command, preloaded, sandboxed, viaSpread, call: call.getText(source).split('\n')[0],
    });
    const inspectVector = (arg: ts.Expression, protectedByParent: boolean, sandboxed: boolean, viaSpread = false) => {
      const resolved = resolve(arg);
      const inner = preloadArg(resolved);
      const vector = inner ? resolve(inner) : resolved;
      if (!vector || !ts.isArrayLiteralExpression(vector)) return;
      const preloaded = protectedByParent || inner !== undefined;
      const index = vector.elements.findIndex(isCli);
      if (index >= 0) {
        const next = vector.elements[index + 1];
        const spread = next && ts.isSpreadElement(next) ? resolve(next.expression) : undefined;
        add(text(spread && ts.isArrayLiteralExpression(spread) ? spread.elements[0] : next), preloaded, sandboxed, viaSpread);
      }
      return { vector, preloaded };
    };
    for (const [index, arg] of call.arguments.entries()) {
      const through = index === 0 ? forwarding.get(callee) : undefined;
      const sandboxed = through ? through.sandboxed : sandboxedOptions(call.arguments[index + 1]);
      const outer = inspectVector(arg, through?.preloaded === true, sandboxed);
      if (!outer) continue;
      // A terminal bridge takes the Node arguments as one spread after its own options.
      for (const element of outer.vector.elements) {
        if (ts.isSpreadElement(element)) inspectVector(element.expression, outer.preloaded, sandboxed, true);
      }
    }
    const first = call.arguments[0];
    if (!first || !childApi.test(callee)) continue;
    if (isCli(first)) {
      const vector = resolve(call.arguments[1]);
      add(vector && ts.isArrayLiteralExpression(vector) ? text(vector.elements[0]) : undefined, false);
    } else if (/(?:^|[/\\\s'\"])dist[/\\]cli\.js(?=$|[\s'\"])/.test(text(resolve(first)) ?? '')) {
      add(undefined, false);
    }
  }
  return found;
}

// These starts get their command from a parameter or a product callback.
// Match only the named start. A literal managed command never qualifies.
const UNKNOWN_STARTS = [
  { path: 'tests/evidence-policy/cli-seam.test.ts', call: 'spawnSync(process.execPath, [cli, ...o.args], {', reason: 'The cases test compliance, gates and help.' },
  { path: 'tests/feature-status-narrow.test.ts', call: "spawnSync(process.execPath, [CLI, feature, '--status'], {", reason: 'Feature is a union of feature switches.' },
  { path: 'tests/feature-toggle-config.test.ts', call: 'spawnSync(process.execPath, [CLI, feature, flag], {', reason: 'The cases pass feature switches only.' },
  { path: 'tests/gates-cli.test.ts', call: "spawnSync('node', [CLI, ...args], {", reason: 'The cases test gates and help.' },
  { path: 'tests/provider-session-start.test.ts', call: "spawn(node, ['--require', preload, cli, ...args], { ...options, env: sandboxEnv(home) })", reason: 'The provider refresh callback supplies the proxy command.' },
  { path: 'tests/tdd-cli.test.ts', call: "spawnSync('node', [CLI, ...args], {", reason: 'The cases test tdd only.' },
] as const;

interface UnguardedSpawn {
  path: string;
  line: number;
  arg: string;
  missing: 'preload' | 'sandboxEnv' | 'import' | 'skipIf' | 'import and skipIf';
}

/** The first line of `content` at which `pattern` matches (patterns may span lines). */
function lineOf(content: string, pattern: RegExp): number {
  const at = pattern.exec(content)?.index ?? 0;
  return content.slice(0, at).split('\n').length;
}

/**
 * Every managed-removal argument in a file that lacks the guard. Pure — the live
 * arm and the seeded probes run this same function.
 */
function findUnguardedManagedSpawns(corpus: readonly CorpusEntry[]): UnguardedSpawn[] {
  const found: UnguardedSpawn[] = [];
  for (const entry of corpus) {
    const hasImport = GUARD_IMPORT.test(entry.content);
    const hasSkip = GUARD_SKIP.test(entry.content);
    const starts = collectCliStarts(entry);
    for (const start of starts) {
      const needsPreload = start.command === undefined
        ? !UNKNOWN_STARTS.some(known => known.path === entry.path && known.call === start.call)
        : MANAGED_COMMANDS.has(start.command);
      const isProbe = entry.path === ISOLATION_PROBE.path && start.call === ISOLATION_PROBE.call;
      const missing = needsPreload && !start.preloaded ? 'preload' : !start.sandboxed && !isProbe ? 'sandboxEnv' : undefined;
      if (missing) found.push({ path: entry.path, line: start.line, arg: start.command ?? `unknown command in ${start.call}`, missing });
    }
    // A preload inside a spread must not exempt other tokens in the file.
    if (starts.some(start => start.preloaded && !start.viaSpread) || (hasImport && hasSkip)) continue;
    const missing = !hasImport && !hasSkip ? 'import and skipIf' : !hasImport ? 'import' : 'skipIf';
    for (const { name, pattern } of MANAGED_REMOVAL_ARGS) {
      if (pattern.test(entry.content)) {
        found.push({ path: entry.path, line: lineOf(entry.content, pattern), arg: name, missing });
      }
    }
  }
  return found;
}

/** Every file in `corpus` that passes a managed-removal argument, guarded or not. */
function findManagedSpawners(corpus: readonly CorpusEntry[]): string[] {
  return corpus.filter(e => MANAGED_REMOVAL_ARGS.some(({ pattern }) => pattern.test(e.content))).map(e => e.path);
}

// ---------------------------------------------------------------------------
// Corpus
// ---------------------------------------------------------------------------

const SELF = 'tests/guards/no-system-managed-spawn.test.ts';
const CODE_EXTENSIONS: readonly string[] = ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'];

const corpus: CorpusEntry[] = walkFiles(path.join(ROOT, 'tests'), file => CODE_EXTENSIONS.includes(path.extname(file)))
  .map(file => ({
    path: path.relative(ROOT, file).split(path.sep).join('/'),
    content: readFileSync(file, 'utf-8'),
  }))
  .filter(entry => entry.path !== SELF);

// ---------------------------------------------------------------------------
// Live arms
// ---------------------------------------------------------------------------

describe('no test spawns the managed-settings removal unguarded (D-TESTS-NO-SYSTEM-MANAGED)', () => {
  it('finds the launches and the in-process removal test', () => {
    expect(corpus.length).toBeGreaterThan(100);
    for (const [file, command] of [
      ['tests/archive/archive-package-contract.test.ts', 'init'],
      ['tests/init-pty-helpers.ts', 'init'],
      ['tests/uninstall-legacy-local.test.ts', 'uninstall'],
    ]) {
      const starts = corpus.filter(entry => entry.path === file).flatMap(collectCliStarts);
      expect(starts.map(start => start.command)).toContain(command);
    }
    expect(findManagedSpawners(corpus)).toContain('tests/installer/charter-render-wiring.test.ts');
  });

  it('names only unknown starts that still exist', () => {
    for (const { path, call, reason } of UNKNOWN_STARTS) {
      const starts = corpus.filter(entry => entry.path === path).flatMap(collectCliStarts);
      expect(starts.filter(start => start.call === call && start.command === undefined), reason).toHaveLength(1);
    }
  });

  it('keeps the worker isolation probe as the only explicit env exception', () => {
    const starts = corpus.filter(entry => entry.path === ISOLATION_PROBE.path).flatMap(collectCliStarts);
    expect(starts.filter(start => start.call === ISOLATION_PROBE.call && start.preloaded)).toHaveLength(1);
  });

  it('requires a sandbox for CLI starts and a preload or skip guard for managed settings', () => {
    const offenders = findUnguardedManagedSpawns(corpus);
    expect(offenders.map(o => `${o.path}:${o.line}: \`${o.arg}\` needs ${o.missing}`)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Seeded probes: the matcher goes red on every spelling a spawn can
// take, and stays green on prose and on a guarded file.
// ---------------------------------------------------------------------------

describe('no-system-managed-spawn guard: seeded probes', () => {
  const FILE = 'tests/example-e2e.test.ts';
  const IMPORT = "import { systemManagedSettingsAtRisk } from './helpers/managed-settings.js';\n";

  it.each(['init', 'uninstall', 'security'])('requires sandboxEnv at each %s launch', command => {
    const content = [
      "import { managedCliArgs, sandboxEnv } from './helpers.js';",
      'const CLI = requireBuiltCli();',
      `spawnSync(process.execPath, managedCliArgs([CLI, '${command}']), { env: sandboxEnv(home) });`,
      `spawnSync(process.execPath, managedCliArgs([CLI, '${command}']));`,
      `spawnSync(process.execPath, managedCliArgs([CLI, '${command}']), { env: process.env });`,
    ].join('\n');
    expect(findUnguardedManagedSpawns([{ path: FILE, content }])).toEqual([
      { path: FILE, line: 4, arg: command, missing: 'sandboxEnv' },
      { path: FILE, line: 5, arg: command, missing: 'sandboxEnv' },
    ]);
  });

  it('requires sandboxEnv for a literal command that needs no preload', () => {
    const content = [
      "import { sandboxEnv } from './helpers.js';",
      "spawnSync(process.execPath, [requireBuiltCli(), '--version'], { env: sandboxEnv(home) });",
      "spawnSync(process.execPath, [requireBuiltCli(), '--version'], { env: process.env });",
    ].join('\n');
    expect(findUnguardedManagedSpawns([{ path: FILE, content }])).toEqual([
      { path: FILE, line: 3, arg: '--version', missing: 'sandboxEnv' },
    ]);
  });

  it.each(UNKNOWN_STARTS)('requires sandboxEnv at $path despite the preload exception', ({ path, call }) => {
    const entry = corpus.find(entry => entry.path === path);
    const start = entry && collectCliStarts(entry).find(start => start.call === call);
    expect(start).toBeDefined();
    const content = entry?.content.replace(SANDBOX_IMPORT, match => match.replace('sandboxEnv', 'unscopedEnv')) ?? '';
    const missing = findUnguardedManagedSpawns([{ path, content }]).filter(item => item.line === start?.line);
    expect(missing.map(item => item.missing)).toEqual(['sandboxEnv']);
    expect(start?.sandboxed).toBe(true);
  });

  it.each([
    { vector: '[cli, ...args]', env: '{ env: sandboxEnv(home) }', missing: 'preload' },
    { vector: 'managedCliArgs([cli, ...args])', env: '{ env: process.env }', missing: 'sandboxEnv' },
  ])('requires $missing when the CLI path is a destructured default', ({ vector, env, missing }) => {
    for (const binding of [
      'const { cli = requireBuiltCli(), args = INIT } = options;',
      'let cli, args; ({ cli = requireBuiltCli(), args = INIT } = options);',
    ]) {
      const content = [
        "import { managedCliArgs, sandboxEnv } from './helpers.js';",
        "const INIT = ['init', '--recommended'];",
        binding,
        `spawnSync(process.execPath, ${vector}, ${env});`,
      ].join('\n');
      expect(findUnguardedManagedSpawns([{ path: FILE, content }]), binding).toEqual([
        { path: FILE, line: 4, arg: 'init', missing },
      ]);
    }
  });

  it.each([
    'env = { ...env, Claude_Config_Dir: inherited };',
    'env = { ...env, [key]: inherited };',
    'env.HOME = inherited;',
    'env[key] = inherited;',
    'env = sandboxEnv(home, process.env);',
    'env = sandboxEnv(home, { ...process.env });',
    'env = sandboxEnv(home, { Home: inherited });',
    'env = sandboxEnv(home, { [key]: inherited });',
  ])('rejects an env override after the sandbox: %s', update => {
    const content = [
      "import { managedCliArgs, sandboxEnv } from './helpers.js';",
      'let env = sandboxEnv(home);',
      update,
      "spawnSync(process.execPath, managedCliArgs([requireBuiltCli(), 'init']), { env });",
    ].join('\n');
    expect(findUnguardedManagedSpawns([{ path: FILE, content }])).toEqual([
      { path: FILE, line: 4, arg: 'init', missing: 'sandboxEnv' },
    ]);
  });

  it.each(['options()', "options({ FLAG: '1' })"])('permits fixture options from %s', options => {
    const entry = { path: FILE, content: launchWithOptions(options) };
    expect(collectCliStarts(entry)).toMatchObject([{ command: 'init', sandboxed: true }]);
    expect(findUnguardedManagedSpawns([entry])).toEqual([]);
  });

  it.each(['options(process.env)', 'options({ ...process.env })', 'options(unverified())'])('refuses unverified options from %s', options => {
    const content = launchWithOptions(options);
    expect(findUnguardedManagedSpawns([{ path: FILE, content }])).toEqual([
      { path: FILE, line: 6, arg: 'init', missing: 'sandboxEnv' },
    ]);
  });

  function launchWithOptions(options: string): string {
    return [
      "import { managedCliArgs, sandboxEnv } from './helpers.js';",
      'function options(extra = {}) {',
      '  const env = sandboxEnv(home, { PATH: bin, ...extra });',
      '  return env;',
      '}',
      `spawnSync(process.execPath, managedCliArgs([requireBuiltCli(), 'init']), { env: ${options} });`,
    ].join('\n');
  }

  it('reports the one unprotected start in a file with a protected start', () => {
    const content = [
      "import { managedCliArgs, sandboxEnv } from './helpers.js';",
      'const CLI = requireBuiltCli();',
      "spawnSync(process.execPath, managedCliArgs([CLI, 'init', '--recommended']), { env: sandboxEnv(home) });",
      "spawnSync(process.execPath, [CLI, 'security', '--disable']);",
    ].join('\n');
    expect(findUnguardedManagedSpawns([{ path: FILE, content }]).map(f => f.line)).toEqual([4]);
  });

  it('reports the bare init spread beside a preloaded terminal start', () => {
    const content = [
      "import { managedCliArgs, sandboxEnv } from './helpers.js';",
      "spawn('/usr/bin/python3', ['-I', bridge, ...managedCliArgs([requireBuiltCli(), 'init', ...args])], { env: sandboxEnv(home) });",
      "spawn('/usr/bin/python3', ['-I', bridge, ...[requireBuiltCli(), 'init', ...args]]);",
    ].join('\n');
    expect(findUnguardedManagedSpawns([{ path: FILE, content }])).toEqual([
      { path: FILE, line: 3, arg: 'init', missing: 'preload' },
    ]);
  });

  it('still checks in-process removal beside a preloaded spread', () => {
    const content = [
      "import { managedCliArgs, sandboxEnv } from './helpers.js';",
      "spawn('/usr/bin/python3', ['-I', bridge, ...managedCliArgs([requireBuiltCli(), 'init'])], { env: sandboxEnv(home) });",
      "runInit(repo, '--security', 'none');",
    ].join('\n');
    expect(findUnguardedManagedSpawns([{ path: FILE, content }])).toEqual([
      { path: FILE, line: 3, arg: '--security none', missing: 'import and skipIf' },
    ]);
  });

  it('reports plain init through an argument-forwarding helper', () => {
    const content = "run(process.execPath, [requireBuiltCli(), 'init', '--recommended']);";
    expect(findUnguardedManagedSpawns([{ path: FILE, content }]).map(f => f.line)).toEqual([1]);
  });
  const SKIP = "it.skipIf(systemManagedSettingsAtRisk())('strips the deny list', () => {});\n";

  it('does not use the in-process skip guard for a CLI start', () => {
    const content = `${IMPORT}${SKIP}spawnSync('node', ['dist/cli.js', 'uninstall']);`;
    expect(findUnguardedManagedSpawns([{ path: FILE, content }]).map(f => f.missing)).toEqual(['preload']);
  });

  it('refuses a start with an unknown command', () => {
    const content = "spawnSync(process.execPath, ['dist/cli.js', ...args]);";
    expect(findUnguardedManagedSpawns([{ path: FILE, content }]).map(f => f.missing)).toEqual(['preload']);
  });

  it('rejects a helper that also forwards the same vector without the preload', () => {
    const content = [
      "import { managedCliArgs } from './helpers.js';",
      'function runNode(args: string[]) {',
      '  spawnSync(process.execPath, managedCliArgs(args));',
      '  spawnSync(process.execPath, args);',
      '}',
      "runNode(['dist/cli.js', 'init', '--recommended']);",
    ].join('\n');
    expect(findUnguardedManagedSpawns([{ path: FILE, content }]).map(f => f.line)).toEqual([6]);
  });

  const KNOWN_BAD: ReadonlyArray<{ name: string; content: string; arg: string; missing: UnguardedSpawn['missing'] }> = [
    { name: 'an init argument array', content: "const MINIMAL = ['init', '--security', 'none'];", arg: '--security none', missing: 'import and skipIf' },
    { name: 'a spread-in argument list', content: "const common = ['--recommended', \"--security\", \"none\"];\nrunCli('init', ...common);", arg: '--security none', missing: 'import and skipIf' },
    { name: 'arguments split across lines', content: "spawnSync('node', [CLI, 'init',\n  '--security',\n  'none',\n]);", arg: '--security none', missing: 'import and skipIf' },
    { name: 'the joined flag', content: "runInit(repo, '--security=none');", arg: '--security=none', missing: 'import and skipIf' },
    { name: 'security --disable', content: "runCli(home, 'security', '--disable');", arg: 'security --disable', missing: 'import and skipIf' },
    { name: 'the import without the skip', content: `${IMPORT}runInit(repo, '--security', 'none');`, arg: '--security none', missing: 'skipIf' },
    { name: 'the skip without the shared import', content: `${SKIP}runInit(repo, '--security', 'none');`, arg: '--security none', missing: 'import' },
    {
      name: 'a skip on a local copy of the helper',
      content: `import { systemManagedSettingsAtRisk } from './local.js';\n${SKIP}runInit(repo, '--security', 'none');`,
      arg: '--security none',
      missing: 'import',
    },
  ];

  for (const probe of KNOWN_BAD) {
    it(`reports ${probe.name}`, () => {
      const found = findUnguardedManagedSpawns([{ path: FILE, content: probe.content }]);
      expect(found.map(f => [f.arg, f.missing])).toEqual([[probe.arg, probe.missing]]);
    });
  }

  it('names the line the argument starts on', () => {
    const found = findUnguardedManagedSpawns([{ path: FILE, content: "// header\n\nrunInit(repo,\n  '--security', 'none');" }]);
    expect(found.map(f => f.line)).toEqual([4]);
  });

  it('does not report prose, other modes, or a guarded file', () => {
    const clean: CorpusEntry[] = [
      { path: FILE, content: "// init --security none strips the managed file\nit('`--security none` re-init', () => {});" },
      { path: FILE, content: "const UNFENCED = { 'security --disable': 'reason' };\nexpect(text).not.toContain('devflow security --disable');" },
      { path: FILE, content: "runInit(repo, '--security', 'user');\nrunCli(home, 'security', '--enable');" },
      { path: FILE, content: `${IMPORT}${SKIP}runInit(repo, '--security', 'none');\nrunCli(home, 'security', '--disable');` },
    ];
    expect(findUnguardedManagedSpawns(clean)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The shared helper
// ---------------------------------------------------------------------------

describe('systemManagedSettingsAtRisk', () => {
  it('is at risk as root whatever the file permissions', () => {
    expect(systemManagedSettingsAtRisk(0, () => false)).toBe(true);
  });

  it('is at risk when the managed file is writable, and not otherwise', () => {
    expect(systemManagedSettingsAtRisk(501, () => true)).toBe(true);
    expect(systemManagedSettingsAtRisk(501, () => false)).toBe(false);
    expect(systemManagedSettingsAtRisk(undefined, () => false)).toBe(false);
  });
});

describe('managedSettingsWritable', () => {
  it('is writable when the file or its directory is, and not on an unsupported platform', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'df-managed-writable-'));
    try {
      const file = path.join(dir, 'managed-settings.json');
      // A missing file in a writable directory: the unlink and a later write both reach it.
      expect(managedSettingsWritable(() => file)).toBe(true);
      writeFileSync(file, '{}');
      expect(managedSettingsWritable(() => file)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(managedSettingsWritable(() => { throw new Error('Managed settings not supported on platform: win32'); })).toBe(false);
  });

  it('is not writable when neither the path nor its directory exists', () => {
    const missing = path.join(os.tmpdir(), `df-managed-missing-${process.pid}`, 'nested', 'managed-settings.json');
    expect(managedSettingsWritable(() => missing)).toBe(false);
  });
});
