import { existsSync, readFileSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { ROOT, walkFiles, type CorpusEntry } from '../helpers.js';

const README = 'README.md';
const CLI_REFERENCE = 'docs/cli-reference.md';
const FILE_ORGANIZATION = 'docs/reference/file-organization.md';
const CHANGELOG = 'CHANGELOG.md';
const BIN_OWNER = 'src/core/tokenmeter-bin.ts';
const BIN_READER = 'src/core/tokenmeter-bin-state.ts';
const PACKAGE = '@dean0x/tokenmeter';
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');
const entry = (relPath: string): CorpusEntry => ({ relPath, content: read(relPath) });
const tree = (dir: string, accept: (file: string) => boolean): CorpusEntry[] =>
  walkFiles(join(ROOT, dir), accept).map((file) => entry(relative(ROOT, file)));

function activeRelease(changelog: string): string {
  // The bump script replaces the first heading. It does not keep an Unreleased heading.
  const heading = /^## \[(?:Unreleased|\d+\.\d+\.\d+(?:-[\w.-]+)?)\][^\r\n]*$/m.exec(changelog);
  return heading ? changelog.slice(heading.index).split(/\r?\n(?=## |---\r?$)/m, 1)[0] : '';
}

// This scan detects known source forms. It does not analyze computed strings or calls through dependencies.
const NETWORK_OR_CREDENTIAL = /['"`](?:node:)?(?:https?|http2|net|tls|dgram|dns(?:\/promises)?|undici|node-fetch|axios|got|ws)['"`]|\b(?:fetch|WebSocket|XMLHttpRequest|EventSource)\s*\(|(?:\bauth\.json|\bcredentials\.(?:json|toml)|\.netrc)\b|\.kimi-code\b|\.gemini[/'"`]|\b(?:state\.vscdb|cursorAuth)\b/;
const RETIRED_READER = /\bcodex-usage\b|\bcodexSnapshotFile\b|\bquota-latest\.json\b|\.codex[/'"`]|['"`]codex-quota['"`]/;
const RELAY_NAME = /\bsubswitch(?:\b|_)/i;
const OLD_NETWORK_CLAIM = /\bmakes? no network call\b|\blocal files only: no credential file, no network\b/i;
const UNSUPPORTED_COMMANDS = [
  /\bnpx\s+(?:-\S+\s+)*['"]?tokenmeter(?=[@\s'"`]|$)/,
  /\bnpx\s+(?:-\S+\s+)*['"]?@dean0x\/tokenmeter(?!@\d+\.\d+\.\d+(?:-[\w.-]+)?(?=[\s'"`]|$))(?=[@\s'"`]|$)/,
  /\b(?:npm|pnpm|bun)\s+(?:install|i|add)\s+(?=[^\r\n`]*\btokenmeter\b)(?:[^\r\n`]*\s)?(?:-g|--global)(?=\s|$|`)/,
  /\b(?:npm|pnpm|bun)\s+(?:-g|--global)\s+(?:install|i|add)\s+[^\r\n`]*\btokenmeter\b/,
  /\byarn\s+global\s+add\s+[^\r\n`]*\btokenmeter\b/,
  /\btokenmeter(?:@[^\s'"`]+)?['"]?\s+--version\b/,
];
const hasUnsupportedCommand = ({ content }: CorpusEntry): boolean =>
  UNSUPPORTED_COMMANDS.some((pattern) => pattern.test(content));

// These two strings are package metadata inputs, not commands or local paths.
const PACKAGE_METADATA: Readonly<Record<string, RegExp>> = {
  [BIN_OWNER]: /^const BIN_NAME = 'tokenmeter';$/m,
  [BIN_READER]: /\bjoin\('node_modules', '@dean0x', 'tokenmeter'\)/,
};

function looksUpTokenmeter({ relPath, content }: CorpusEntry): boolean {
  const metadata = PACKAGE_METADATA[relPath];
  const source = metadata ? content.replace(metadata, '') : content;
  return /['"`]tokenmeter(?=['"`\s])|\b(?:which|where|command\s+-v)\s+tokenmeter\b/.test(source);
}

const privatePath = (...parts: string[]): string => ['', ...parts].join('/');
// Dummy paths in tests and in the docs for users. Do not exempt a whole file or folder prefix.
const WINDOWS_DOCS_EXAMPLE = ['C:', 'Users', 'Name', 'claude-tmp'].join('\\');
const DUMMY_PATHS: Readonly<Record<string, readonly string[]>> = {
  'docs/cli-reference.md': [WINDOWS_DOCS_EXAMPLE],
  'CHANGELOG.md': [WINDOWS_DOCS_EXAMPLE],
  'tests/hud-components.test.ts': [privatePath('home', 'user', 'projects', 'my-app')],
  'tests/hud-render.test.ts': [privatePath('home', 'user', 'project')],
  'tests/uninstall-logic.test.ts': [
    privatePath('tmp', 'devflow-d8-disjoint'), privatePath('Users', 'testuser'),
    privatePath('Users', 'testuser', '.devflow', 'skills'), privatePath('tmp', '.devflow'),
    privatePath('tmp', 'devflow-a4-test'), privatePath('tmp', 'x'),
  ],
};

function hasLocalPath({ relPath, content }: CorpusEntry): boolean {
  const paths = /(?:^|[\s'"`(=])((?:\/(?:Users|home|tmp|var\/tmp|var\/folders|private\/tmp|private\/var\/folders)\/|[A-Z]:\\+Users\\+|\.\.\/(?:devflow|tokenmeter)-)[^\s'"`),;]+)/gi;
  return [...content.matchAll(paths)].some((match) => !(DUMMY_PATHS[relPath] ?? []).includes(match[1]));
}

function expectClean(files: readonly CorpusEntry[], rejects: (file: CorpusEntry) => boolean): void {
  expect(files.length).toBeGreaterThan(0);
  expect(files.filter((file) => file.content.trim() === '').map((file) => file.relPath)).toEqual([]);
  expect(files.filter(rejects).map((file) => file.relPath)).toEqual([]);
}

function matches(rule: RegExp): (file: CorpusEntry) => boolean {
  return ({ content }) => rule.test(content);
}

const hudSources = (): CorpusEntry[] => tree('src/hud', (file) => file.endsWith('.ts'));
const newHudSources = (): CorpusEntry[] => [entry('src/hud/tokenmeter.ts'), entry(BIN_READER), entry(BIN_OWNER)];
const currentChangelog = (): CorpusEntry => ({ relPath: CHANGELOG, content: activeRelease(read(CHANGELOG)) });
const codexDocs = (): CorpusEntry[] => [entry(CLI_REFERENCE), entry(FILE_ORGANIZATION)];

function documentedOffVersions(text: string): string[] {
  return [...text.matchAll(/\bnpx\s+@dean0x\/tokenmeter@([^\s`]+)\s+config\s+app_server\s+off(?=[\s`]|$)/g)].map((match) => match[1]);
}

function documentedConfigVersions(text: string): { version: string; switchName: string; state: string }[] {
  const commands = /\bnpx\s+(?:-\S+\s+)*['"]?@dean0x\/tokenmeter(?:@([^\s'"`]+))?['"]?\s+config\s+(app_server|gemini_limits|kimi_limits|cursor_limits)\s+(on|off)(?=[\s'"`]|$)/g;
  return [...text.matchAll(commands)].map((match) => ({ version: match[1] ?? '', switchName: match[2], state: match[3] }));
}

const importedModules = (source: string): string[] =>
  ts.preProcessFile(source, true, true).importedFiles.map(({ fileName }) => fileName).sort();

const childProcessImporters = (files: readonly CorpusEntry[]): string[] =>
  files.filter(({ content }) => importedModules(content).some((name) => name === 'node:child_process' || name === 'child_process'))
    .map(({ relPath }) => relPath).sort();

const LIMIT_QUOTA = 'src/hud/components/limit-quota.ts';
const LIMIT_QUOTA_IMPORTS = ['../../core/routing-providers.js', '../colors.js', '../types.js', './usage-quota.js'];

function dependencyPin(): string | null {
  const pkg: unknown = JSON.parse(read('package.json'));
  if (typeof pkg !== 'object' || pkg === null || !('dependencies' in pkg)) return null;
  const deps = pkg.dependencies;
  if (typeof deps !== 'object' || deps === null || !(PACKAGE in deps)) return null;
  const version = deps[PACKAGE];
  return typeof version === 'string' ? version : null;
}

const RETIRED_FILES = ['src/hud/codex-usage.ts', 'tests/hud-codex-usage.test.ts'];
const tokenmeterTests = [
  'tests/hud-components.test.ts', 'tests/hud-installed-layout.test.ts', 'tests/hud-providers.test.ts', 'tests/hud-render.test.ts',
  'tests/hud-tokenmeter.test.ts', 'tests/installer/charter-render-wiring.test.ts', 'tests/packaging.test.ts',
  'tests/tokenmeter-bin.test.ts', 'tests/tokenmeter-contract.test.ts', 'tests/uninstall-logic.test.ts',
  'tests/guards/hud-usage-source.test.ts',
];

const existingPaths = (files: readonly string[]): string[] => files.filter((file) => existsSync(join(ROOT, file)));

describe('HUD Codex usage source', () => {
  it('does not open network connections or read credential files from the HUD or its bin modules', () => {
    const hud = hudSources();
    expect(hud.length).toBeGreaterThan(0);
    expectClean([...hud, entry(BIN_OWNER), entry(BIN_READER)], matches(NETWORK_OR_CREDENTIAL));
  });

  it('does not use PATH to find the tokenmeter executable', () => {
    expectClean(newHudSources(), looksUpTokenmeter);
    expectClean(hudSources(), looksUpTokenmeter);
  });

  it('has no Codex log reader, proxy snapshot reader, or old cache key', () => {
    expect(RETIRED_FILES.length).toBeGreaterThan(0);
    expect(existingPaths(RETIRED_FILES)).toEqual([]);
    const hud = hudSources();
    expect(hud.length).toBeGreaterThan(0);
    expectClean([...hud, entry('src/core/cache.ts'), entry(BIN_OWNER), entry(BIN_READER)], matches(RETIRED_READER));
  });

  it('uses only local stdin data for the week forecast, with no HUD entry gather', () => {
    const forecast = read('src/hud/components/week-forecast.ts');
    const imports = ts.preProcessFile(forecast, true, true).importedFiles.map(({ fileName }) => fileName);
    expect(imports.sort()).toEqual(['../colors.js', '../types.js', './usage-quota.js']);

    const hudEntry = read('src/hud/index.ts');
    expect(hudEntry).toContain('resolveComponents(config)');
    expect(hudEntry).not.toMatch(/forecast/i);
  });

  it('keeps child_process imports in the three current HUD files', () => {
    expect(childProcessImporters(hudSources())).toEqual([
      'src/hud/components/version-badge.ts', 'src/hud/git.ts', 'src/hud/tokenmeter.ts',
    ]);
  });

  it('pins the limit quota component to its local render dependencies', () => {
    expect(importedModules(read(LIMIT_QUOTA))).toEqual(LIMIT_QUOTA_IMPORTS);
  });

  it('names no relay package in the current docs or the new HUD sources', () => {
    expectClean([...codexDocs(), currentChangelog(), ...hudSources(), ...newHudSources()], matches(RELAY_NAME));
  });

  it('does not claim the HUD makes no network call', () => {
    expectClean(codexDocs(), matches(OLD_NETWORK_CLAIM));
  });

  it('contains no local checkout, home, or temporary path in the HUD changes', () => {
    const goldens = tree('tests/fixtures/golden', (file) => /^install-snapshot-.*\.txt$/.test(basename(file)));
    expect(goldens.length).toBeGreaterThan(0);
    expectClean([
      ...codexDocs(), currentChangelog(), ...hudSources(), ...goldens, ...tokenmeterTests.map(entry),
      ...['package.json', 'package-lock.json', 'src/core/cache.ts', 'src/core/fs-atomic.ts', BIN_OWNER, BIN_READER,
        'src/cli/commands/init.ts', 'src/cli/commands/init-questions.ts', 'src/cli/commands/uninstall.ts',
        'src/targets/claude-code/installer.ts'].map(entry),
    ], hasLocalPath);
  });

  it('does not tell users to run or install an unscoped package', () => {
    const src = tree('src', (file) => ['', '.ts', '.js', '.cjs', '.mjs', '.sh', '.md', '.mds', '.json'].includes(extname(file)));
    const docs = tree('docs', (file) => file.endsWith('.md'));
    expect(src.length).toBeGreaterThan(0);
    expect(docs.length).toBeGreaterThan(0);
    // Empty templates are part of these trees. They have no commands to check.
    expectClean([...src, ...docs].filter((file) => file.content.trim()).concat(entry(README), currentChangelog()), hasUnsupportedCommand);
  });

  it('documents the exact package pin in the off command in the CLI reference', () => {
    const pin = dependencyPin();
    expect(pin).toMatch(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
    expect(documentedOffVersions(read(CLI_REFERENCE))).toEqual([pin]);
  });

  it('uses the exact package pin in all documented limit config commands', () => {
    const pin = dependencyPin();
    expect(pin).toMatch(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
    const docs = [entry(README), ...tree('docs', (file) => file.endsWith('.md'))];
    const commands = docs.flatMap(({ relPath, content }) =>
      documentedConfigVersions(content).map((command) => ({ relPath, ...command })));
    expect(commands.filter(({ version }) => version !== pin)).toEqual([]);
  });

  it('documents the exact limit config pairs in the CLI reference', () => {
    const commands = documentedConfigVersions(read(CLI_REFERENCE));
    const pairs = new Set(commands.map(({ switchName, state }) => `${switchName} ${state}`));
    expect(pairs).toEqual(new Set([
      'app_server off', 'gemini_limits on', 'gemini_limits off', 'kimi_limits on', 'kimi_limits off',
    ]));
  });
});

describe('HUD source guard controls', () => {
  it.each([
    "import { request } from 'node:https';", "const net = require('net');", "await import('undici');",
    'await globalThis.fetch(url);', "const file = join(home, 'auth.json');",
  ])('rejects a network or credential source: %s', (line) => expect(line).toMatch(NETWORK_OR_CREDENTIAL));

  it.each([
    "const providerDir = join(home, '.kimi-code');",
    "const providerDir = join(home, '.gemini');",
    "const providerFile = join(home, '.gemini/state');",
    "const databaseName = 'state.vscdb';",
    "const key = 'cursorAuth';",
    "const key = 'cursorAuth/account';",
  ])('rejects a provider credential path or key: %s', (line) => expect(line).toMatch(NETWORK_OR_CREDENTIAL));

  it.each([
    "const providerId = 'cursor';",
    "const setting = 'cursor_limits';",
  ])('accepts a Cursor quota reference: %s', (line) => expect(line).not.toMatch(NETWORK_OR_CREDENTIAL));

  it.each([
    "import { spawn } from 'node:child_process';",
    "const cp = require('child_process');",
    "const cp = await import('node:child_process');",
  ])('detects a new child_process importer: %s', (content) => {
    const relPath = 'src/hud/components/probe.ts';
    expect(childProcessImporters([{ relPath, content }])).toEqual([relPath]);
  });

  it('detects an extra dependency in the limit quota component', () => {
    const source = `${read(LIMIT_QUOTA)}\nimport 'node:fs';`;
    expect(importedModules(source)).not.toEqual(LIMIT_QUOTA_IMPORTS);
  });

  it.each([
    "execFile('tokenmeter', ['hud']);", "execFile('which', ['tokenmeter']);",
    "exec('command -v tokenmeter');", "const finder = which(\n  'tokenmeter',\n);",
  ])('rejects a PATH lookup: %s', (content) => expect(looksUpTokenmeter({ relPath: BIN_OWNER, content })).toBe(true));

  it('detects an existing path in the list of removed files', () => {
    const present = 'src/hud/tokenmeter.ts';
    expect(existingPaths([...RETIRED_FILES, present])).toEqual([present]);
  });

  it.each([
    "import { read } from './codex-usage.js';", "readFile(join(home, '.codex', 'sessions'));",
    'const snapshot = config.codexSnapshotFile;', "readFile('quota-latest.json');", "readCache(dir, 'codex-quota');",
  ])('rejects a retired reader or cache source: %s', (line) => expect(line).toMatch(RETIRED_READER));

  it.each([
    privatePath('Users', 'sample', 'checkout'), privatePath('home', 'sample', 'checkout'),
    privatePath('tmp', 'sample'), privatePath('private', 'var', 'folders', 'sample'),
    ['C:', 'Users', 'sample'].join('\\'), ['..', 'tokenmeter-sample'].join('/'),
  ])('rejects a local path: %s', (content) => expect(hasLocalPath({ relPath: README, content })).toBe(true));

  it.each([
    'npx tokenmeter hud', 'npx --yes tokenmeter@latest hud', 'npx @dean0x/tokenmeter config app_server off',
    'npx @dean0x/tokenmeter@latest hud', 'npm install -g tokenmeter', 'npm i tokenmeter --global',
    'npm --global install tokenmeter', 'yarn global add tokenmeter', 'tokenmeter --version',
  ])('rejects an unsupported command: %s', (content) => expect(hasUnsupportedCommand({ relPath: README, content })).toBe(true));

  it('extracts both versions if a second off command has a different version', () => {
    const good = `npx ${PACKAGE}@1.2.3 config app_server off`;
    const wrong = `npx ${PACKAGE}@1.2.4 config app_server off`;
    expect(documentedOffVersions(good)).toEqual(['1.2.3']);
    expect(documentedOffVersions(wrong)).not.toEqual(['1.2.3']);
    expect(documentedOffVersions('')).not.toEqual(['1.2.3']);
    expect(documentedOffVersions(`${good}\n${wrong}`)).toEqual(['1.2.3', '1.2.4']);
    expect(hasUnsupportedCommand({ relPath: README, content: good })).toBe(false);
  });

  it('detects mismatched and absent pins across the config switches', () => {
    const text = [
      `npx ${PACKAGE}@1.2.3 config app_server off`,
      `npx --yes "${PACKAGE}@1.2.4" config gemini_limits on`,
      `npx ${PACKAGE} config kimi_limits off`,
      `npx ${PACKAGE}@1.2.6 config cursor_limits on`,
      `npx ${PACKAGE} config cursor_limits off`,
      `npx ${PACKAGE}@1.2.5 config other on`,
    ].join('\n');
    expect(documentedConfigVersions(text)).toEqual([
      { version: '1.2.3', switchName: 'app_server', state: 'off' },
      { version: '1.2.4', switchName: 'gemini_limits', state: 'on' },
      { version: '', switchName: 'kimi_limits', state: 'off' },
      { version: '1.2.6', switchName: 'cursor_limits', state: 'on' },
      { version: '', switchName: 'cursor_limits', state: 'off' },
    ]);
  });

  it('rejects the old HTTP claim', () => {
    expect('The HUD makes no network call.').toMatch(OLD_NETWORK_CLAIM);
    expect('Neither devflow nor tokenmeter makes an HTTP call.').not.toMatch(OLD_NETWORK_CLAIM);
  });

  it.each(['[Unreleased]', '[4.0.0] - 2026-01-01'])('checks the current changelog entry under %s and skips history', (heading) => {
    const good = '- Devflow proxy.';
    const bad = '- The package is subswitch.';
    const current = `## ${heading}\n\n### Changed\n\n${good}\n\n---\n\n## [3.0.0] - 2025-01-01\n${bad}\n`;
    expect(activeRelease(current).trimEnd()).toBe(`## ${heading}\n\n### Changed\n\n${good}`);
    expect(activeRelease(current)).not.toMatch(RELAY_NAME);
    expect(activeRelease(current.replace(good, bad))).toMatch(RELAY_NAME);
  });
});
