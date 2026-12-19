import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { isMap, isScalar, isSeq, parseDocument, Scalar, visit } from 'yaml';
import type { YAMLMap } from 'yaml';
import { ROOT } from '../helpers.js';

type Bundle = Readonly<Record<string, string>>;
type Conversion =
  | { state: 'complete'; text: string; view: { description?: string } }
  | { state: 'absent' | 'eligible' | 'rejected'; reason?: string };
type Header =
  | { kind: 'missing' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'map'; map: YAMLMap; body: readonly string[]; warnings: readonly string[] };

const format: {
  TYPE_LINE: string;
  HEADING: string;
  convertKb(text: string): Conversion;
  convertIndex(text: string, descriptions: ReadonlyMap<string, string>): Conversion;
} = createRequire(import.meta.url)(join(ROOT, 'src/assets/scripts/lib/knowledge-format.cjs'));
const TYPE = format.TYPE_LINE.slice('type: '.length);
const INDEX = 'index.md';
const KB_PATH = /^[a-z0-9-]{1,50}\/KNOWLEDGE\.md$/;
const ENTRY = /^\* \[[^\[\]]*\]\(([a-z0-9-]{1,50}\/KNOWLEDGE\.md)\) - .*$/;
const FEATURES = '.devflow/features';
const read = (file: string) => readFileSync(file, 'utf8');
const fixture = (file: string) => read(join(ROOT, 'tests/fixtures/okf', file));
const block = (fields: string) => `---\n${fields}\n---\n`;

function frontmatter(text: string): Header {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '---') return { kind: 'missing' };
  const close = lines.indexOf('---', 1);
  if (close < 0) return { kind: 'invalid', reason: 'unclosed frontmatter' };
  // Use yaml for its YAML 1.2 core schema and syntax tree. It adds no runtime dependency.
  const doc = parseDocument(lines.slice(1, close).join('\n'), { version: '1.2', schema: 'core', uniqueKeys: true });
  const error = doc.errors[0];
  if (error) return { kind: 'invalid', reason: error.code };
  if (!isMap(doc.contents)) return { kind: 'invalid', reason: 'not a mapping' };
  return { kind: 'map', map: doc.contents, body: lines.slice(close + 1), warnings: doc.warnings.map(warning => warning.code) };
}

function stringValue(node: unknown): string | undefined {
  return isScalar(node) && typeof node.value === 'string' && node.value.trim() !== '' ? node.value : undefined;
}

function quotedVersion(node: unknown): boolean {
  return isScalar(node) && (node.type === Scalar.QUOTE_DOUBLE || node.type === Scalar.QUOTE_SINGLE) &&
    typeof node.value === 'string' && /^\d+\.\d+$/.test(node.value);
}

// Check the bundle frontmatter and index rules from OKF sections 8 and 11.
// An index is optional. Link resolution and the devflow file shape are not bundle rules.
function bundleIssues(bundle: Bundle): string[] {
  return Object.entries(bundle).flatMap(([file, text]) => {
    const header = frontmatter(text);
    if (header.kind === 'missing') return [];
    if (header.kind === 'invalid') return [`${file}: ${header.reason}`];
    if (file.endsWith('/index.md')) return [`${file}: nested index frontmatter`];
    if (file === INDEX && header.map.has('okf_version') && !quotedVersion(header.map.get('okf_version', true))) {
      return [`${file}: version is not a quoted string`];
    }
    return [];
  });
}

function producerYamlIssues(header: Extract<Header, { kind: 'map' }>): string[] {
  let hasAlias = false;
  visit(header.map, { Alias() { hasAlias = true; return visit.BREAK; } });
  return hasAlias ? [...header.warnings, 'alias'] : [...header.warnings];
}

function isFullDate(value: string | undefined): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function kbIssues(text: string): string[] {
  const header = frontmatter(text);
  if (header.kind !== 'map') return [header.kind === 'missing' ? 'missing frontmatter' : header.reason];
  const { map } = header;
  const tags = map.get('tags', true);
  return [
    ...producerYamlIssues(header),
    ...(stringValue(map.get('type', true)) !== TYPE ? ['wrong type'] : []),
    ...(stringValue(map.items[0]?.key) !== 'type' ? ['type not first'] : []),
    ...['title', 'description'].filter(key => !stringValue(map.get(key, true))),
    ...(!isSeq(tags) || tags.items.some(tag => !isScalar(tag) || typeof tag.value !== 'string') ? ['tags'] : []),
    ...['created', 'updated'].filter(key => !isFullDate(stringValue(map.get(key, true)))),
  ];
}

function indexIssues(bundle: Bundle, kbs: readonly string[]): string[] {
  const text = bundle[INDEX];
  if (text === undefined) return ['missing index'];
  const header = frontmatter(text);
  if (header.kind !== 'map') return [header.kind === 'missing' ? 'missing frontmatter' : header.reason];
  const issues = producerYamlIssues(header);
  if (!quotedVersion(header.map.get('okf_version', true))) issues.push('version is not a quoted string');
  const [heading, ...rows] = header.body.filter(line => line.trim() !== '');
  if (heading !== format.HEADING || rows.some(line => line.startsWith('#'))) issues.push('expected one heading');
  const entries = rows.map(line => ENTRY.exec(line)?.[1]);
  if (entries.some(entry => entry === undefined)) issues.push('invalid entry');
  if (JSON.stringify(entries.filter(entry => entry !== undefined).sort()) !== JSON.stringify(kbs)) {
    issues.push('entries do not match KBs');
  }
  if (Object.keys(bundle).some(file => file.endsWith('/index.md'))) issues.push('nested index');
  return issues;
}

function producerIssues(bundle: Bundle): string[] {
  const kbs = Object.keys(bundle).filter(file => KB_PATH.test(file)).sort();
  return [
    ...kbs.flatMap(file => kbIssues(bundle[file]).map(issue => `${file}: ${issue}`)),
    ...indexIssues(bundle, kbs).map(issue => `${INDEX}: ${issue}`),
  ];
}

function complete(result: Conversion, file: string): Extract<Conversion, { state: 'complete' }> {
  if (result.state === 'complete') return result;
  throw new Error(`${file}: conversion ${result.state} (${result.reason ?? 'no reason'})`);
}

function convertBundle(legacy: Bundle): Bundle {
  const descriptions = new Map<string, string>();
  const kbs = Object.fromEntries(Object.entries(legacy).filter(([file]) => file !== INDEX).map(([file, text]) => {
    const converted = complete(format.convertKb(text), file);
    const description = converted.view.description;
    if (description !== undefined) descriptions.set(dirname(file), description);
    return [file, converted.text];
  }));
  return { ...kbs, [INDEX]: complete(format.convertIndex(legacy[INDEX], descriptions), INDEX).text };
}

const KB = 'sample/KNOWLEDGE.md';
const FIELDS = `${format.TYPE_LINE}\ntitle: Sample\ndescription: Use this sample.\ntags: [testing]\ncreated: 2024-02-29\nupdated: 2026-12-20`;
const VALID_KB = block(FIELDS);
const VERSION = block('okf_version: "0.3"');
const ROW = `* [Sample](${KB}) - Use this sample.\n`;
const VALID_INDEX = `${VERSION}\n${format.HEADING}\n\n${ROW}`;
const VALID_BUNDLE: Bundle = { [KB]: VALID_KB, [INDEX]: VALID_INDEX };

function trackedBundle(): Bundle {
  const tracked = execFileSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--', FEATURES], {
    cwd: ROOT, encoding: 'utf8', timeout: 5_000,
  });
  const files = tracked.split('\0').filter(Boolean).map(file => file.slice(FEATURES.length + 1));
  expect(files).toContain(INDEX);
  return Object.fromEntries(files.map(file => {
    if (file !== INDEX) expect(file).toMatch(KB_PATH);
    return [file, read(join(ROOT, FEATURES, file))];
  }));
}

function importsYaml(source: string): boolean {
  return ts.preProcessFile(source, true, true).importedFiles.some(({ fileName }) => /^yaml(?:\/|$)/.test(fileName));
}

describe('OKF YAML conformance', () => {
  it('checks a valid fixture and all converted frozen fixtures (TP-13)', () => {
    const kbs = [...fixture('frontmatter-legacy.txt').matchAll(/^=== ([a-z0-9-]+)\n([\s\S]*?)(?=^=== |(?![\s\S]))/gm)];
    expect(kbs.length).toBeGreaterThan(0);
    const frozen = Object.fromEntries(kbs.map(([, slug, text]) => [`${slug}/KNOWLEDGE.md`, text]));
    const converted = convertBundle({ ...frozen, [INDEX]: fixture('index-legacy.md') });
    for (const bundle of [VALID_BUNDLE, converted]) {
      expect(bundleIssues(bundle)).toEqual([]);
      expect(producerIssues(bundle)).toEqual([]);
    }
  });

  it('checks the converted tracked corpus in a temp folder (TP-13)', () => {
    const converted = convertBundle(trackedBundle());
    const temp = mkdtempSync(join(tmpdir(), 'devflow-okf-conformance-'));
    try {
      for (const [file, text] of Object.entries(converted)) {
        const path = join(temp, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
      }
      const slugs = readdirSync(temp, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
      const paths = [INDEX, ...slugs.map(slug => `${slug}/KNOWLEDGE.md`)];
      const bundle = Object.fromEntries(paths.map(file => [file, read(join(temp, file))]));
      const count = Object.keys(bundle).filter(file => KB_PATH.test(file)).length;
      expect(count).toBeGreaterThan(0);
      expect(count).toBe(slugs.length);
      expect(bundle).toEqual(converted);
      expect(bundleIssues(bundle)).toEqual([]);
      expect(producerIssues(bundle)).toEqual([]);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it.each([
    ['no opening line', FIELDS + '\n---\n', 'missing frontmatter'],
    ['duplicate key', block(`${FIELDS}\ntitle: Duplicate`), 'DUPLICATE_KEY'],
    ['a non-mapping', block('- item'), 'not a mapping'],
    ['a missing type', block(FIELDS.replace(`${format.TYPE_LINE}\n`, '')), 'wrong type'],
    ['a foreign type', block(FIELDS.replace(format.TYPE_LINE, 'type: Reference')), 'wrong type'],
    ['a type after the first key', block(`extra: value\n${FIELDS}`), 'type not first'],
    ['an empty title', block(FIELDS.replace('title: Sample', 'title: " "')), 'title'],
    ['an empty description', block(FIELDS.replace('description: Use this sample.', 'description: ""')), 'description'],
    ['scalar tags', block(FIELDS.replace('[testing]', 'testing')), 'tags'],
    ['a non-string tag item', block(FIELDS.replace('[testing]', '[true]')), 'tags'],
    ['an impossible date', block(FIELDS.replace('2024-02-29', '2025-02-29')), 'created'],
    ['a date-time instead of a full date', block(FIELDS.replace('2026-12-20', '2026-12-20T00:00:00Z')), 'updated'],
    ['an alias in an extension', block(`${FIELDS}\nextra: {value: &one 1, copy: *one}`), 'alias'],
    ['an unknown tag in an extension', block(`${FIELDS}\nextra: !custom value`), 'TAG_RESOLVE_FAILED'],
  ])('rejects a producer KB with %s (TP-14)', (_name, kb, reason) => {
    expect(producerIssues({ ...VALID_BUNDLE, [KB]: kb })).toContain(`${KB}: ${reason}`);
  });

  it.each([
    ['an unquoted version', { [INDEX]: VALID_INDEX.replace('"0.3"', '0.3') }, 'version is not a quoted string'],
    ['a non-mapping root block', { [INDEX]: VALID_INDEX.replace(VERSION, block('- item')) }, 'not a mapping'],
    ['two headings', { [INDEX]: `${VALID_INDEX}\n## Other\n` }, 'expected one heading'],
    ['a legacy line', { [INDEX]: VALID_INDEX.replace(ROW, '- **sample** — src/sample — Use this sample.\n') }, 'invalid entry'],
    ['a nested index', { 'sample/index.md': '# Sample\n' }, 'nested index'],
    ['a dangling link', { [INDEX]: VALID_INDEX.replace(KB, 'absent/KNOWLEDGE.md') }, 'entries do not match KBs'],
    ['an unlisted KB', { 'extra/KNOWLEDGE.md': VALID_KB }, 'entries do not match KBs'],
    ['a repeated link', { [INDEX]: VALID_INDEX + ROW }, 'entries do not match KBs'],
  ] satisfies readonly [string, Bundle, string][])('rejects a producer index with %s (TP-15)', (_name, changes, reason) => {
    expect(producerIssues({ ...VALID_BUNDLE, ...changes })).toContain(`${INDEX}: ${reason}`);
  });

  it.each([
    ['several sections', { [KB]: VALID_KB, [INDEX]: VALID_INDEX + '\n## Other\n' }],
    ['scalar tags', { ...VALID_BUNDLE, [KB]: VALID_KB.replace('[testing]', 'testing') }],
    ['a foreign type', { ...VALID_BUNDLE, [KB]: VALID_KB.replace(format.TYPE_LINE, 'type: Reference') }],
    ['a broken link', { [KB]: VALID_KB, [INDEX]: VALID_INDEX.replace(KB, 'absent/KNOWLEDGE.md') }],
    ['no index', { [KB]: VALID_KB }],
    ['a nested index with no frontmatter', { ...VALID_BUNDLE, 'sample/index.md': '# Sample\n' }],
  ] satisfies readonly [string, Bundle][])('accepts %s in a general bundle but not producer output (TP-66)', (_name, bundle) => {
    expect(bundleIssues(bundle)).toEqual([]);
    expect(producerIssues(bundle)).not.toEqual([]);
  });

  it('pins yaml as a devDependency only (TP-16)', () => {
    const manifest: { devDependencies?: Record<string, unknown>; dependencies?: Record<string, unknown> } =
      JSON.parse(read(join(ROOT, 'package.json')));
    expect(manifest.devDependencies?.yaml).toEqual(expect.stringMatching(/^\d+\.\d+\.\d+$/));
    expect(manifest.dependencies?.yaml).toBeUndefined();
  });

  it('does not import or require yaml under src (TP-16)', () => {
    const importers = readdirSync(join(ROOT, 'src'), { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name))
      .map(entry => join(entry.parentPath, entry.name))
      .filter(file => importsYaml(read(file)));
    expect(importers).toEqual([]);
  });

  it.each(["import { parseDocument } from 'yaml';", "const parser = require('yaml');", "void import('yaml');"])(
    'detects a source dependency on yaml: %s (TP-16)', (source) => {
      expect(importsYaml(source)).toBe(true);
    },
  );
});
