/**
 * This guard checks direct TypeScript resolver calls, path builds, and config reads.
 * A green run does not prove that a listed call uses the correct target.
 * This guard does not trace values through variables, wrappers, or runtime code.
 * It treats a rooted `agents/devflow` suffix as a candidate without tracing its root.
 * In rooted `join` and `resolve` paths, an unknown folder segment before `devflow` can stand for `agents`.
 * The `.claude` folder check covers `join` and `resolve` calls, not standalone path text.
 * The prompt guard checks installed text. The atomic-write guard checks writes.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { SETTINGS_CALLERS, type SettingsCaller, type SettingsCallerKind } from '../fixtures/settings-callers.js';
import { ROOT, walkFiles } from '../helpers.js';

interface Source { readonly file: string; readonly content: string }

const ADAPTER = 'src/targets/claude-code/install-targets.ts';
const GUIDANCE = 'Use getInstallTarget, or add or update a row with a class and a reason.';

const RESOLVERS = new Set(['getClaudeDirectory', 'getInstallationPaths', 'resolveInstallationPaths']);
const PATH_BUILDERS = new Set(['join', 'resolve']);
const CONFIG_DIR = 'CLAUDE_CONFIG_DIR';

type Site = Pick<SettingsCaller, 'file' | 'scope' | 'kind'>;

function memberName(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return undefined;
}

function readsConfigDir(node: ts.Node, isEnv: (node: ts.Node) => boolean): boolean {
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) &&
      ts.isVariableDeclaration(node.parent.parent)) {
    const { initializer } = node.parent.parent;
    const key = node.propertyName ?? node.name;
    return initializer !== undefined && isEnv(initializer) &&
      (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && key.text === CONFIG_DIR;
  }
  if (!(ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) ||
      memberName(node) !== CONFIG_DIR || !isEnv(node.expression)) return false;
  const parent = node.parent;
  return !(ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken);
}

function importBindings(file: ts.SourceFile, isModule: (name: string) => boolean, names: ReadonlySet<string>) {
  const functions = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
        !isModule(statement.moduleSpecifier.text)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) namespaces.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    else {
      for (const specifier of bindings.elements) {
        if (!specifier.isTypeOnly && names.has((specifier.propertyName ?? specifier.name).text)) {
          functions.add(specifier.name.text);
        }
      }
    }
  }
  return { functions, namespaces };
}

function callsMember(node: ts.CallExpression, namespaces: ReadonlySet<string>, names: ReadonlySet<string>): boolean {
  const callee = node.expression;
  if (!(ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))) return false;
  const receiver = callee.expression;
  const base = ts.isPropertyAccessExpression(receiver) && ['posix', 'win32'].includes(receiver.name.text)
    ? receiver.expression : receiver;
  const name = memberName(callee);
  return ts.isIdentifier(base) && namespaces.has(base.text) && name !== undefined && names.has(name);
}

function isConcat(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
}

// A percent sign marks a value the source does not spell out.
function textShape(node: ts.Node): string {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(span => '%' + span.literal.text).join('');
  if (isConcat(node)) return textShape(node.left) + textShape(node.right);
  if (ts.isParenthesizedExpression(node)) return textShape(node.expression);
  return '%';
}

function pathKind(shape: string, built = false): SettingsCallerKind | undefined {
  const normalized = shape.replaceAll('\\', '/');
  if (normalized === 'settings.json') return 'settings path';
  // Reject prose before a literal path. A join or resolve call already gives us a path.
  if (!built && !/^(?:[/~.%]|[\w-]+\/)/.test(normalized)) return undefined;
  if (normalized.endsWith('/settings.json')) return 'settings path';
  if (/\/agents\/devflow(?:\/|$)/.test(normalized)) return 'agents path';
  if (built && /\/%\/devflow(?:\/|$)/.test(normalized)) return 'agents path';
  if (built && /(?:^|\/)\.claude(?:\/|$)/.test(normalized)) return 'claude folder';
  return undefined;
}

function actionOwner(action: ts.Node): string | undefined {
  // Follow the command chain to its variable, if it has one.
  const owner = ts.findAncestor(action.parent, node => {
    if (ts.isVariableDeclaration(node)) return true;
    return ts.isCallExpression(node) || ts.isPropertyAccessExpression(node) ? false : 'quit';
  });
  return owner && ts.isVariableDeclaration(owner) && ts.isIdentifier(owner.name) ? owner.name.text : undefined;
}

function functionScope(node: ts.Node, outer: string): string {
  if (!ts.isFunctionLike(node)) return outer;
  const qualified = (name: string): string => outer === '<module>' ? name : `${outer}.${name}`;
  if (node.name) return qualified(node.name.getText());
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return qualified(parent.name.text);
  if (ts.isCallExpression(parent) && memberName(parent.expression) === 'action') {
    return `${actionOwner(node) ?? outer}.action`;
  }
  return outer;
}

function collectSites(source: Source): Site[] {
  const file = ts.createSourceFile(source.file, source.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const resolvers = importBindings(file, name => /(?:^|\/)claude-paths(?:\.[jt]s)?$/.test(name), RESOLVERS);
  const paths = importBindings(file, name => name === 'path' || name === 'node:path', PATH_BUILDERS);
  const processBindings = importBindings(file, name => name === 'process' || name === 'node:process', new Set(['env']));
  const isEnv = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node)) return processBindings.functions.has(node.text);
    return (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && memberName(node) === 'env' &&
      ts.isIdentifier(node.expression) && (node.expression.text === 'process' || processBindings.namespaces.has(node.expression.text));
  };
  const isPathCall = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node) &&
    (ts.isIdentifier(node.expression) ? paths.functions.has(node.expression.text) : callsMember(node, paths.namespaces, PATH_BUILDERS));
  const sites: Site[] = [];

  function kindOf(node: ts.Node): SettingsCallerKind | undefined {
    if (ts.isCallExpression(node) && (ts.isIdentifier(node.expression)
      ? RESOLVERS.has(node.expression.text) || resolvers.functions.has(node.expression.text)
      : callsMember(node, resolvers.namespaces, RESOLVERS))) return 'resolver call';
    if (readsConfigDir(node, isEnv)) return 'config directory read';
    if (isPathCall(node)) return pathKind(node.arguments.map(textShape).join('/'), true);
    if (!ts.isStringLiteralLike(node) && !ts.isTemplateExpression(node) && !isConcat(node)) return undefined;
    // The enclosing build owns its operands. Do not count a suffix twice.
    const parent = ts.findAncestor(node.parent, candidate => !ts.isParenthesizedExpression(candidate));
    if (!parent || isConcat(parent) || isPathCall(parent) || ts.isTemplateSpan(parent)) return undefined;
    if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression) &&
        (parent.expression.expression.getText(file) === 'console' || parent.expression.expression.getText(file) === 'p.log')) return undefined;
    return pathKind(textShape(node));
  }

  function visit(node: ts.Node, outer: string): void {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node)) return;
    const scope = functionScope(node, outer);
    const kind = kindOf(node);
    if (kind) sites.push({ file: source.file, scope, kind });
    ts.forEachChild(node, child => visit(child, scope));
  }
  visit(file, '<module>');
  return sites;
}

const siteKey = ({ file, scope, kind }: Site): string => `${file}: ${scope}: ${kind}`;

function collectDefects(sources: readonly Source[], rows: readonly SettingsCaller[]): string[] {
  const actual = new Map<string, number>();
  const expected = new Map<string, number>();
  const defects: string[] = [];
  for (const source of sources) {
    if (source.file === ADAPTER) continue;
    for (const site of collectSites(source)) {
      const key = siteKey(site);
      actual.set(key, (actual.get(key) ?? 0) + 1);
    }
  }
  for (const row of rows) {
    const key = siteKey(row);
    if (expected.has(key) || !Number.isSafeInteger(row.count) || row.count < 1 || !row.reason.trim()) {
      defects.push(`${key}: duplicate or invalid row. ${GUIDANCE}`);
    }
    expected.set(key, row.count);
  }
  for (const key of new Set([...actual.keys(), ...expected.keys()])) {
    const count = actual.get(key) ?? 0;
    const wanted = expected.get(key) ?? 0;
    if (count !== wanted) defects.push(`${key}: found ${count}, expected ${wanted}. ${GUIDANCE}`);
  }
  return defects.sort();
}

const probe = (body: string, imports = ''): Source => ({
  file: 'src/probe.ts',
  content: `${imports}\nfunction probe() {\n${body}\n}`,
});

const probeRow: SettingsCaller = {
  file: 'src/probe.ts', scope: 'probe', kind: 'resolver call', count: 1,
  class: 'user only', reason: 'Uses the user install.',
};

const expectClean = (defects: readonly string[]): void => {
  expect(defects.length, defects.join('\n')).toBe(0);
};

describe('Claude Code install target paths', () => {
  it('accounts for all direct sites outside the adapter', () => {
    const sources = walkFiles(path.join(ROOT, 'src'), f => f.endsWith('.ts'))
      .map(file => ({ file: path.relative(ROOT, file).split(path.sep).join('/'), content: readFileSync(file, 'utf8') }));
    expect(sources.some(source => source.file === ADAPTER)).toBe(true);
    expectClean(collectDefects(sources, SETTINGS_CALLERS));
  });

  it.each<[SettingsCallerKind, string, string?]>([
    ['resolver call', 'getClaudeDirectory();'],
    ['resolver call', 'getInstallationPaths();'],
    ['resolver call', 'resolveInstallationPaths();'],
    ['resolver call', 'findClaude();', "import { getClaudeDirectory as findClaude } from './targets/claude-code/claude-paths.js';"],
    ['resolver call', 'claudePaths.getClaudeDirectory();', "import * as claudePaths from './targets/claude-code/claude-paths.js';"],
    ['settings path', "const file = 'settings.json'; return join(claudeDir, file);", "import { join } from 'node:path';"],
    ['settings path', "return resolve('Claude Code', 'settings.json');", "import { resolve } from 'path';"],
    ['settings path', "return path.join(claudeDir, 'settings.json');", "import * as path from 'node:path';"],
    ['settings path', "return makePath(claudeDir, 'settings.json');", "import { join as makePath } from 'node:path';"],
    ['settings path', 'return `${claudeDir}/settings.json`;'],
    ['settings path', "return claudeDir + '/settings.json';"],
    ['agents path', "return path.join(claudeDir, 'agents', 'devflow');", "import * as path from 'node:path';"],
    ['agents path', "return join(claudeDir, 'agents/devflow', file);", "import { join } from 'path';"],
    ['agents path', 'return `${claudeDir}/agents/devflow`;'],
    ['agents path', "return join(claudeDir, kind, 'devflow');", "import { join } from 'node:path';"],
    ['agents path', "return path.join(claudeDir, typeDir, 'devflow', file);", "import * as path from 'node:path';"],
    ['claude folder', "return join(homedir(), '.claude');", "import { join } from 'node:path';"],
    ['claude folder', "return join(repoRoot, '.claude', 'skills');", "import { join } from 'node:path';"],
    ['settings path', "return join(repoRoot, '.claude', 'settings.json');", "import { join } from 'node:path';"],
    ['config directory read', 'return process.env.CLAUDE_CONFIG_DIR;'],
    ['config directory read', "return process.env['CLAUDE_CONFIG_DIR'];"],
    ['config directory read', 'const { CLAUDE_CONFIG_DIR: config } = process.env; return config;'],
    ['config directory read', 'return vars.CLAUDE_CONFIG_DIR;', "import { env as vars } from 'node:process';"],
    ['config directory read', 'return proc.env.CLAUDE_CONFIG_DIR;', "import proc from 'node:process';"],
  ])('reports an unlisted %s in %s', (kind, body, imports) => {
    expect(collectDefects([probe(body, imports)], [])).toEqual([
      `src/probe.ts: probe: ${kind}: found 1, expected 0. ${GUIDANCE}`,
    ]);
  });

  it.each([
    ['no match', '// resolver call removed', 0],
    ['an extra match', 'getClaudeDirectory(); getClaudeDirectory();', 2],
  ])('reports a listed row with %s', (_label, body, count) => {
    expect(collectDefects([probe(body)], [probeRow])).toEqual([
      `src/probe.ts: probe: resolver call: found ${count}, expected 1. ${GUIDANCE}`,
    ]);
  });

  it('accepts a listed site with the correct count', () => {
    expectClean(collectDefects([probe('getClaudeDirectory();')], [probeRow]));
  });

  it('accepts direct sites in the adapter', () => {
    expectClean(collectDefects([{ ...probe('getClaudeDirectory();'), file: ADAPTER }], []));
  });

  it.each([
    "console.error('Check ~/.claude/settings.json');",
    "console.log('settings.json');",
    'console.log(`Check ${claudeDir}/settings.json`);',
    "// path.join(getClaudeDirectory(), 'settings.json'); process.env.CLAUDE_CONFIG_DIR;",
    "type Config = typeof process.env.CLAUDE_CONFIG_DIR | '/probe/settings.json';",
    "return join(claudeDir, 'managed-settings.json');",
    "return join(repoRoot, '.claude-cache', 'skills');",
    "return join(kind, 'devflow', file);",
    'return `agents/devflow/${name}.md`;',
  ])('does not treat this code as a direct site: %s', body => {
    expectClean(collectDefects([probe(body, "import { join } from 'node:path';")], []));
  });
});
