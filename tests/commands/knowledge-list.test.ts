import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import * as prompts from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { knowledgeCommand } from '../../src/cli/commands/knowledge/index.js';
import { handleList } from '../../src/cli/commands/knowledge/list.js';
import * as assets from '../../src/core/assets.js';
import * as knowledgeOkf from '../../src/core/knowledge-okf.js';

vi.mock('@clack/prompts', () => ({
  intro: vi.fn(), outro: vi.fn(), log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const root = resolve(import.meta.dirname, '../..');
const INDEX = 'index.md';
const version = '---\nokf_version: "0.3"\n---\n';
const header = (fields: string) => `---\n${fields}\n---\n`;
const legacy = (slug: string) => header(`name: ${slug}\nfeature: ${slug}\ndescription: About ${slug}.\ndirectories: [src/${slug}, test/${slug}]`);
const okf = (slug: string) => legacy(slug).replace('name:', 'type: Feature Knowledge\ntitle:');
const oldLine = (slug: string) => `- **${slug}** — src/${slug}, test/${slug} — About ${slug}.\n`;
const newLine = (slug: string) => `* [src/${slug}, test/${slug}](${slug}/KNOWLEDGE.md) - About ${slug}.\n`;
const noKnowledge = 'No feature knowledge bases found.';
const stripColor = (line: string) => line.replaceAll(/\x1b\[[0-9;]*m/g, '');

let temp: string;
let checkout: string;
let home: string;
let output: string[];
let previousExitCode: typeof process.exitCode;

beforeEach(() => {
  previousExitCode = process.exitCode;
  process.exitCode = undefined;
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-knowledge-list-')));
  checkout = join(temp, 'checkout');
  home = join(temp, 'home');
  mkdirSync(checkout);
  mkdirSync(home);
  output = [];
  vi.spyOn(console, 'log').mockImplementation((line: string) => { if (line) output.push(stripColor(line)); });
  vi.spyOn(process, 'cwd').mockReturnValue(checkout);
  vi.stubEnv('HOME', home);
});

afterEach(() => {
  process.exitCode = previousExitCode;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  rmSync(temp, { recursive: true, force: true });
});

function feature(name: string): string {
  return join(checkout, '.devflow/features', name);
}

function write(name: string, text: string): void {
  const path = feature(name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function expectSkipped(text: string | RegExp): void {
  expect(vi.mocked(prompts.log.warn).mock.calls).toHaveLength(1);
  expect(prompts.log.warn).toHaveBeenCalledWith(expect.stringMatching(text));
  expect(prompts.log.info).not.toHaveBeenCalledWith(expect.stringContaining(noKnowledge));
  expect(process.exitCode ?? 0).toBe(0);
}

const row = (slug: string) => [`  ${slug}`, `    areas:      src/${slug}, test/${slug}`, `    use when:   About ${slug}.`];
const crlf = (text: string) => text.replaceAll('\n', '\r\n');

describe('knowledge --status', () => {
  it.each(['win32', 'linux'] as const)('reports the state on %s with the saved switch on', async platform => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
    mkdirSync(join(home, '.devflow'));
    writeFileSync(join(home, '.devflow', 'manifest.json'), '{"features":{"knowledge":true}}');
    write('a/KNOWLEDGE.md', okf('a'));
    execFileSync('git', ['init', '-q'], { cwd: checkout });
    write('../config.json', '{"features":{"knowledge":false}}');
    execFileSync('git', ['add', '-f', '.devflow/config.json'], { cwd: checkout });
    try {
      await knowledgeCommand.parseAsync(['--status'], { from: 'user' });
      expect(vi.mocked(prompts.log.info).mock.calls.map(([line]) => stripColor(line))).toEqual([
        platform === 'win32'
          ? 'The update of feature knowledge does not work on Windows. Feature knowledge stays off.'
          : 'Status: enabled',
        'Knowledge bases: 1',
      ]);
      expect(prompts.log.warn).toHaveBeenCalledWith(expect.stringContaining('.devflow/config.json'));
      expect(process.exitCode ?? 0).toBe(0);
    } finally {
      knowledgeCommand.setOptionValue('status', undefined);
    }
  });
});

describe('knowledge list (TP-9, TP-17 to TP-21, TP-52)', () => {
  it.each([
    ['legacy', legacy('a'), oldLine('a')],
    ['OKF', okf('a'), version + '# Feature Knowledge\n' + newLine('a')],
    ['mixed', okf('a'), version + oldLine('a')],
    ['missing index', legacy('a'), null],
    ['frontmatter only', header('name: a\ndescription: About a.\ndirectories: [src/a, test/a]'), null],
    ['root-only index', okf('a'), version],
    ['block list', okf('a').replace('[src/a, test/a]', '\n  - src/a\n  - test/a'), null],
    ['CRLF', crlf(legacy('a')), crlf(oldLine('a'))],
  ])('lists the same slug, areas and description with %s', async (_label, kb, index) => {
    write('a/KNOWLEDGE.md', kb);
    if (index !== null) write(INDEX, index);
    await handleList();
    expect(output).toEqual(row('a'));
    expect(prompts.log.warn).not.toHaveBeenCalled();
  });

  it('keeps the first cache line and lists every readable KB, even with no cache line', async () => {
    write('a/KNOWLEDGE.md', legacy('a'));
    write('b/KNOWLEDGE.md', okf('b'));
    write('c/KNOWLEDGE.md', legacy('c'));
    write(INDEX, oldLine('a') + newLine('a').replace('src/a, test/a', 'later') + oldLine('orphan'));
    await handleList();
    expect(output).toEqual([...row('a'), ...row('b'), ...row('c')]);
    expectSkipped(/^Skipped 1 .*duplicate/);
  });

  it('uses only the first link for identity, not slugs and links in the description', async () => {
    write('a/KNOWLEDGE.md', okf('a').replace('About a.', 'See **b** and b/KNOWLEDGE.md.'));
    write('b/KNOWLEDGE.md', okf('b'));
    write(INDEX, newLine('a').replace('About a.', 'See **b** and [b](b/KNOWLEDGE.md).'));
    await handleList();
    expect(output).toEqual([
      ...row('a').slice(0, 2), '    use when:   See **b** and b/KNOWLEDGE.md.', ...row('b'),
    ]);
  });

  it('refuses ambiguous, unsupported, non-regular and bare CR input in one line', async () => {
    write('a/KNOWLEDGE.md', header('directories: {nested: value}'));
    write('b/KNOWLEDGE.md', legacy('b').replace('About b.', 'About\rb.'));
    mkdirSync(feature('c/KNOWLEDGE.md'), { recursive: true });
    write(INDEX, '- **a** — src — one — two\n');
    await handleList();
    expect(output).toEqual([]);
    expectSkipped(/^Skipped 4 .*1 ambiguous-entry.*1 frontmatter.*1 line-ends.*1 unsafe path/);
  });

  it.each(['.devflow', '.devflow/features', '.devflow/features/a', '.devflow/features/a/KNOWLEDGE.md', '.devflow/features/index.md'])('does not follow a link at %s', async (name) => {
    const outside = join(temp, 'outside');
    mkdirSync(outside);
    const link = join(checkout, name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(outside, link);
    await handleList();
    expect(output).toEqual([]);
    expectSkipped(/^Skipped 1 .*unsafe path/);
  });

  it('does not read a hard-linked KB or a directory at the index path', async () => {
    const outside = join(temp, 'outside.md');
    writeFileSync(outside, okf('a'));
    mkdirSync(feature('a'), { recursive: true });
    linkSync(outside, feature('a/KNOWLEDGE.md'));
    mkdirSync(feature(INDEX));
    await handleList();
    expect(output).toEqual([]);
    expectSkipped(/^Skipped 2 .*2 unsafe path/);
  });

  it('does not follow dangling links or open a FIFO', async () => {
    mkdirSync(feature('a'), { recursive: true });
    symlinkSync(join(temp, 'absent'), feature('a/KNOWLEDGE.md'));
    execFileSync('mkfifo', [feature(INDEX)]);
    await handleList();
    expectSkipped(/^Skipped 2 .*2 unsafe path/);
  });

  it('counts ungated names and link targets without using them', async () => {
    write('a/KNOWLEDGE.md', okf('a'));
    write('UNGATED/KNOWLEDGE.md', okf('a'));
    const targets = ['../a/KNOWLEDGE.md', '/a/KNOWLEDGE.md', 'https://example.invalid/a/KNOWLEDGE.md', '%61/KNOWLEDGE.md', 'A/KNOWLEDGE.md'];
    write(INDEX, targets.map((target) => `* [not areas](${target}) - See [a](a/KNOWLEDGE.md).\n`).join(''));
    await handleList();
    expect(output).toEqual(row('a'));
    expectSkipped(/^Skipped 6 .*5 index target.*1 slug/);
  });

  it.each([
    ['1,000 entries', 1001, '.hidden-'],
    ['500 slug folders', 501, 'slug-'],
  ])('reports an incomplete list past %s', async (_label, count, prefix) => {
    mkdirSync(feature(''), { recursive: true });
    for (let i = 0; i < count; i++) mkdirSync(feature(`${prefix}${i}`));
    await handleList();
    expectSkipped(/^Skipped 1 .*limit.*incomplete/);
  });

  it('reports an incomplete list for oversized files but keeps readable KBs', async () => {
    write('a/KNOWLEDGE.md', okf('a'));
    write('b/KNOWLEDGE.md', 'x'.repeat(256 * 1024 + 1));
    write(INDEX, 'x'.repeat(64 * 1024 + 1));
    await handleList();
    expect(output).toEqual(row('a'));
    expectSkipped(/^Skipped 2 .*2 limit.*incomplete/);
  });

  it('tells a new project how it gets its first knowledge base', async () => {
    await handleList();
    expect(prompts.log.info).toHaveBeenCalledWith(expect.stringContaining('/devflow:implement can create the first base from durable knowledge.'));
  });

  it('reports none found for an index without any KBs', async () => {
    write(INDEX, oldLine('a'));
    await handleList();
    expect(prompts.log.info).toHaveBeenCalledWith(expect.stringContaining(noKnowledge));
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('refuses a checkout root mismatch before it reads a KB', async () => {
    execFileSync('git', ['init', '-q'], { cwd: checkout });
    write('a/KNOWLEDGE.md', okf('a'));
    vi.mocked(process.cwd).mockReturnValue(feature('a'));
    await handleList();
    expect(output).toEqual([]);
    expect(prompts.log.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('root mismatch'));
    expect(process.exitCode).toBe(1);
  });

  it('does not fall back to the working folder if Git cannot answer', async () => {
    write('a/KNOWLEDGE.md', okf('a'));
    vi.stubEnv('PATH', home);
    await handleList();
    expect(output).toEqual([]);
    expect(prompts.log.error).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);
  });

  it('reports one error if the package helper is present but its format library is missing', async () => {
    write('a/KNOWLEDGE.md', okf('a'));
    const helper = 'knowledge-okf.cjs';
    cpSync(join(assets.scriptsDir(), helper), join(home, helper));
    vi.spyOn(assets, 'scriptsDir').mockReturnValue(home);
    await handleList();
    expect(output).toEqual([]);
    expect(prompts.log.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('format'));
    expect(process.exitCode).toBe(1);
  });

  it('sets a failure status when the inventory reader returns an error', async () => {
    const loaded = knowledgeOkf.loadKnowledgeOkf();
    assert(loaded.ok);
    vi.spyOn(knowledgeOkf, 'loadKnowledgeOkf').mockReturnValue({
      ok: true,
      value: { ...loaded.value, inventory: () => ({ ok: false, reason: 'error', paths: [] }) },
    });
    await handleList();
    expect(output).toEqual([]);
    expect(prompts.log.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('inventory'));
    expect(process.exitCode).toBe(1);
  });

  it('does not emit control characters from index text', async () => {
    write('a/KNOWLEDGE.md', okf('a'));
    write(INDEX, '* [src\x07/a](a/KNOWLEDGE.md) - About a.\n');
    await handleList();
    expect(output.join('\n')).not.toContain('\x07');
  });

  const formatChars = '\u200b\u200c\u200d\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069';
  it.each([
    ['frontmatter', header(`directories: [src${formatChars}/a]\ndescription: About${formatChars}a.`), null],
    ['index', header('name: a'), `* [src${formatChars}/a](a/KNOWLEDGE.md) - About${formatChars}a.\n`],
  ])('replaces invisible format characters in areas and descriptions from %s', async (_source, kb, index) => {
    write('a/KNOWLEDGE.md', kb);
    if (index !== null) write(INDEX, index);
    await handleList();
    const spaces = ' '.repeat(14);
    expect(output).toEqual(['  a', `    areas:      src${spaces}/a`, `    use when:   About${spaces}a.`]);
  });
});

describe('knowledge list reference and corpus (TP-18, TP-48)', () => {
  it('documents the bounded list and offers no JSON option', () => {
    const section = readFileSync(join(root, 'docs/cli-reference.md'), 'utf8').split('## Feature Knowledge')[1]?.split('\n## ')[0] ?? '';
    for (const text of ['bounded devflow reader', 'legacy', 'OKF', 'Skipped', '.devflow/features/', 'knowledge-okf.cjs', '* [{areas}]({slug}/KNOWLEDGE.md) - {description}']) {
      expect(section).toContain(text);
    }
    expect(section).not.toContain('--json');
    expect(knowledgeCommand.commands.find((command) => command.name() === 'list')?.helpInformation()).not.toMatch(/--json/);
  });

  it('keeps the same corpus rows after conversion, with and without the index', async () => {
    const corpus = join(root, '.devflow/features');
    const names = readdirSync(corpus, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    expect(names.length).toBeGreaterThan(0);
    const format = createRequire(import.meta.url)(join(assets.scriptsDir(), 'lib/knowledge-format.cjs')) as {
      convertKb: (input: Buffer) => { state: string; text?: string; view?: { description?: string } };
      convertIndex: (input: Buffer, descriptions: ReadonlyMap<string, string>) => { state: string; text?: string };
    };
    const descriptions = new Map<string, string>();
    const converted = new Map<string, string>();
    for (const name of names) {
      const kb = `${name}/KNOWLEDGE.md`;
      const before = readFileSync(join(corpus, kb));
      const after = format.convertKb(before);
      expect(after.state, name).toBe('complete');
      expect(after.text, name).toBeTypeOf('string');
      if (after.view?.description) descriptions.set(name, after.view.description);
      converted.set(kb, after.text ?? '');
      write(kb, before.toString('utf8'));
    }
    const indexedBefore = readFileSync(join(corpus, INDEX));
    const indexedAfter = format.convertIndex(indexedBefore, descriptions);
    expect(indexedAfter.state).toBe('complete');
    expect(indexedAfter.text).toBeTypeOf('string');
    await handleList();
    const frontmatterRows = output.splice(0);
    expect(frontmatterRows).toHaveLength(names.length * 3);
    write(INDEX, indexedBefore.toString('utf8'));
    await handleList();
    const indexedRows = output.splice(0);
    expect(indexedRows).toHaveLength(names.length * 3);
    for (const [path, text] of converted) write(path, text);
    write(INDEX, indexedAfter.text ?? '');
    await handleList();
    expect(output.splice(0)).toEqual(indexedRows);
    rmSync(feature(INDEX));
    await handleList();
    expect(output).toEqual(frontmatterRows);
    expect(prompts.log.warn).not.toHaveBeenCalled();
  });
});
