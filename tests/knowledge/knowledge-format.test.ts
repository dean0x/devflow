import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

type Source = string | Uint8Array;
type Entry = Readonly<{ slug: string; areas: string; description: string }>;
type KbView = Readonly<{ description?: string; directories: readonly string[]; title?: string; name?: string }>;
type Result<View> = Readonly<
  | { state: 'complete' | 'eligible'; readable: true; text: string; view: View }
  | { state: 'rejected'; readable: boolean; reason: string; view?: View }
  | { state: 'absent'; readable: false }
>;
type Kb = Result<KbView>;
type Index = Result<{ entries: readonly Entry[] }>;
type Descriptions = ReadonlyMap<string, string>;
type Format = {
  parseKb(input: Source): Kb;
  convertKb(input: Source): Kb;
  parseIndex(input: Source | null, descriptions?: Descriptions): Index;
  convertIndex(input: Source | null, descriptions?: Descriptions): Index;
  appendIndexEntry(input: Source, entry: Entry): Index;
  checkKbProjection(before: Source, after: Source): Readonly<{ ok: boolean }>;
  checkIndexProjection(before: Source, after: Source, descriptions?: Descriptions): Readonly<{ ok: boolean }>;
  listView(index: Index, kbs: readonly { slug: string; kb: Kb }[], skipped?: Readonly<Record<string, number>>): Readonly<{
    entries: readonly Entry[]; skipped: Readonly<Record<string, number>>;
  }>;
};

const root = resolve(import.meta.dirname, '../..');
const script = join(root, 'src/assets/scripts/lib/knowledge-format.cjs');
const format: Format = createRequire(import.meta.url)(script);
const fixture = (file: string) => readFileSync(join(root, 'tests/fixtures/okf', file), 'utf8');
const header = (fields: string) => `---\n${fields}\n---\n`;
const completeHeader = (fields: string) => header(`type: Feature Knowledge\n${fields}`);
const version = '---\nokf_version: "0.3"\n---\n';
const heading = '# Feature Knowledge\n\n';
const legacy = '- **a** — src/a — Use for A.\n';
const okf = '* [src/a](a/KNOWLEDGE.md) - Use for A.\n';
const entry = { slug: 'a', areas: 'src/a', description: 'Use for A.' };
const viewOf = (result: Kb) => 'view' in result ? result.view : undefined;

function completeText<View>(result: Result<View>): string {
  expect(result.state).toBe('complete');
  return result.state === 'complete' ? result.text : '';
}

function expectKbConversion(input: string, expected: string): void {
  const result = format.convertKb(input);
  expect(completeText(result)).toBe(expected);
  expect(format.parseKb(expected)).toEqual(result);
  expect(format.checkKbProjection(input, expected)).toEqual({ ok: true });
}

describe('KB conversion', () => {
  it.each([
    ['inline list and quoted name', 'name: "Project \\"A\\""\ncategory: \'domain-knowledge\'\ndirectories: [a, "b,c"]',
      'title: "Project \\"A\\""\ntags: [\'domain-knowledge\']\ndirectories: [a, "b,c"]'],
    ['block list and unknown fields', '# Comment\nname: \'It\'\'s a KB\'\n\ndirectories:\n  - a\n  - "b,c"\nupdated: 2026-12-19',
      '# Comment\ntitle: \'It\'\'s a KB\'\n\ndirectories:\n  - a\n  - "b,c"\nupdated: 2026-12-19'],
    ['a partial KB', 'name:   "true"\t\ncreated: 2026-12-19', 'title:   "true"\t\ncreated: 2026-12-19'],
    ['an empty value before a key', 'unknown:\nname: Title\ncategory: guides', 'unknown:\ntitle: Title\ntags: [guides]'],
  ])('keeps all other bytes with %s', (_, before, after) => {
    const body = '\n# Body\nname: body\n\nLast line without LF';
    expectKbConversion(header(before) + body, completeHeader(after) + body);
  });

  it('preserves a complete KB and its foreign type without a final LF', () => {
    const text = header('type: "Foreign type"\ntitle: Existing\nupdated: 2026-12-19').slice(0, -1);
    expectKbConversion(text, text);
  });

  it.each([
    ['line', '# retained\n'.repeat(60)],
    ['byte', `#${'a'.repeat(8 * 1024 - Buffer.byteLength(completeHeader('title: Title')) - 2)}\n`],
  ])('converts a header exactly at the %s limit', (_, padding) => {
    const input = header(`${padding}name: Title`);
    expectKbConversion(input, completeHeader(`${padding}title: Title`));
    expect(format.convertKb(header(`${padding}#\nname: Title`))).toMatchObject({ state: 'rejected', readable: true });
  });

  it('refuses a converted KB over 256 KiB and accepts the exact limit', () => {
    const input = header('name: Title');
    const head = completeHeader('title: Title');
    const body = 'x'.repeat(256 * 1024 - head.length);
    expectKbConversion(input + body, head + body);
    expect(format.convertKb(input + body + 'x')).toMatchObject({ state: 'rejected', reason: 'too-large' });
  });

  it.each([
    ['name: X\ntitle: Y', 'conflict'], ['category: guides\ntags: [guides]', 'conflict'],
    ['type: Foreign\nname: X', 'conflict'], ['type: null', 'conflict'],
    ['type: true', 'conflict'], ['type: 1.25e-2', 'conflict'], ['type: 0x2f', 'conflict'],
    ['type: []', 'conflict'], ['type: " "', 'conflict'], ['type:', 'conflict'],
    ['name: [Title]', 'value'], ['name: null', 'value'], ['name: ~', 'value'],
    ['name:', 'value'], ['name: ""', 'value'], ['category: [guides]', 'value'],
    ['category: "False"', 'value'], ['category: Null', 'value'], ['category: has spaces', 'value'],
    ['name: "See ADR-123"', 'value'], ['category: "PF-100"', 'value'],
    ['name: "Read https://example.invalid"', 'value'], ['name: mailto:example.invalid', 'value'],
    ['category: "https://example.invalid"', 'value'],
  ])('refuses %j with readable frontmatter (%s)', (fields, reason) => {
    const input = header(fields);
    expect(format.convertKb(input)).toMatchObject({ state: 'rejected', readable: true, reason });
  });

  it.each([
    'unknown: |', 'unknown: >-', 'unknown: &x X', 'unknown: *x', 'unknown: !str x',
    'unknown: {x: y}', 'unknown: [a, {x: y}]', 'unknown: [a,,b]', 'unknown: [[a]]',
    'unknown: plain: scalar', 'unknown: plain # comment', 'unknown:\n  nested: X',
    'unknown: X\n  - stray', 'unknown: X\nunknown: Y', 'unknown: "bad\\n"',
    'unknown: "no end', 'unknown: end:', 'unknown:\n  - ',
  ])('refuses unsupported frontmatter %j', (field) => {
    expect(format.parseKb(header(field))).toMatchObject({ state: 'rejected', readable: false, reason: 'frontmatter' });
  });

  it('applies line-end rules after the conflict and complete states', () => {
    const crlf = (value: string) => value.replaceAll('\n', '\r\n');
    const input = crlf(header('name: Title\ndescription: Read me'));
    expect(format.convertKb(input)).toMatchObject({
      state: 'rejected', reason: 'line-ends', readable: true, view: { description: 'Read me' },
    });
    expect(format.convertKb(crlf(header('name: T\ntitle: T')))).toMatchObject({ reason: 'conflict' });
    expectKbConversion(crlf(header('type: "null"')), crlf(header('type: "null"')));
    expect(format.parseKb(header('name: A\rB'))).toMatchObject({ reason: 'line-ends', readable: false });
  });

  it.each([
    ['BOM', `\uFEFF${header('name: T')}`, 'encoding'],
    ['bad UTF-8', Uint8Array.of(0xc0, 0xaf), 'encoding'],
    ['lone surrogate', header('name: \uD800'), 'encoding'],
    ['unclosed header', '---\nname: T\n--\n', 'frontmatter'],
    ['noninitial header', `\n${header('name: T')}`, 'frontmatter'],
    ['too many lines', header('#\n'.repeat(62) + 'name: T'), 'bounds'],
    ['too many header bytes', header(`#${'é'.repeat(4096)}`), 'bounds'],
    ['too many file bytes', header('name: T') + 'é'.repeat(128 * 1024), 'bounds'],
  ])('rejects unreadable KB input: %s', (_, input, reason) => {
    expect(format.parseKb(input)).toMatchObject({ state: 'rejected', readable: false, reason });
  });

  it('does not interpret or change path fields', () => {
    const fields = 'resource: ../external.md\nsources: [https://example.invalid]\nsuperseded_by: ./other\nlicense: "a/b"';
    expectKbConversion(header(`name: T\n${fields}`), completeHeader(`title: T\n${fields}`));
  });

  it('rejects an equal but requoted title, a misplaced type and any changed body byte', () => {
    const before = header('name: "Title"\nupdated: 2026-12-19') + '\nBody';
    for (const after of [
      completeHeader("title: 'Title'\nupdated: 2026-12-19") + '\nBody',
      header('title: "Title"\ntype: Feature Knowledge\nupdated: 2026-12-19') + '\nBody',
      completeHeader('title: "Title"\nupdated: 2026-12-19') + '\nBody\n',
    ]) {
      expect(format.checkKbProjection(before, after)).toMatchObject({ ok: false });
    }
  });
});

describe('index conversion', () => {
  it.each([
    ['no root or heading', legacy, version + '\n' + heading + okf],
    ['missing version only', '---\nlicense: Custom\n---\n' + heading + okf, '---\nokf_version: "0.3"\nlicense: Custom\n---\n' + heading + okf],
    ['existing version and heading', '---\n# comment\nokf_version: future\nlicense: Custom\n---\n' + heading + legacy, '---\n# comment\nokf_version: future\nlicense: Custom\n---\n' + heading + okf],
    ['empty version and duplicates', '---\nokf_version:\n---\n' + heading + legacy + legacy, '---\nokf_version:\n---\n' + heading + okf + okf],
    ['foreign links and text', '[Notes](notes.md)\n\n* [Foreign](../a/KNOWLEDGE.md) - Keep\n' + legacy, version + '\n[Notes](notes.md)\n\n* [Foreign](../a/KNOWLEDGE.md) - Keep\n' + heading + okf],
    ['root-only', version, version],
    ['no final LF', legacy.trimEnd(), (version + '\n' + heading + okf).trimEnd()],
  ])('keeps all other index bytes with %s', (_, before, after) => {
    const converted = format.convertIndex(before);
    expect(completeText(converted)).toBe(after);
    expect(format.parseIndex(after)).toEqual(converted);
    expect(format.checkIndexProjection(before, after)).toEqual({ ok: true });
  });

  it('adds the heading before the first new entry and preserves the root bytes', () => {
    const base = '---\n# Keep\nokf_version: "other"\n---';
    expect(completeText(format.appendIndexEntry(base, entry))).toBe(base + '\n' + heading + okf);
    expect(format.appendIndexEntry(base, { ...entry, description: 'x'.repeat(300) })).toMatchObject({ state: 'rejected' });
    expect(format.appendIndexEntry(base, { ...entry, slug: '..' })).toMatchObject({ state: 'rejected' });
    expect(format.appendIndexEntry(base, { ...entry, areas: 'x\ny' })).toMatchObject({ state: 'rejected' });
    expect(format.appendIndexEntry(base, { ...entry, areas: 'src](b/KNOWLEDGE.md) - other' }))
      .toMatchObject({ state: 'rejected', reason: 'value' });
  });

  it('splits an entry with more than one dash only at the matched KB description', () => {
    const before = '- **a** — src — extra — Use for A.\n';
    const descriptions = new Map([['a', 'Use for A.']]);
    const after = version + '\n' + heading + '* [src — extra](a/KNOWLEDGE.md) - Use for A.\n';
    expect(completeText(format.convertIndex(before, descriptions))).toBe(after);
    expect(format.checkIndexProjection(before, after, descriptions)).toEqual({ ok: true });
    expect(format.parseIndex(before, new Map([['a', 'A.']]))).toMatchObject({ state: 'rejected', reason: 'ambiguous-entry' });
  });

  it.each([
    ['ambiguous entry', '- **a** — src — one — two\n', 'ambiguous-entry'],
    ['bracketed areas', '- **a** — [src] — Use\n', 'ambiguous-entry'],
    ['ungated slug', '- **../a** — src — Use\n', 'ambiguous-entry'],
    ['overlong slug', `- **${'a'.repeat(51)}** — src — Use\n`, 'ambiguous-entry'],
    ['bare CR', legacy + '\r', 'line-ends'],
    ['two headings', heading + heading + legacy, 'heading'],
    ['late heading', legacy + heading, 'heading'],
    ['a refused root block', header('license: {bad: value}') + legacy, 'frontmatter'],
    ['an overflow after conversion', legacy + 'x'.repeat(64 * 1024 - Buffer.byteLength(legacy)), 'too-large'],
    ['a BOM', '\uFEFF' + legacy, 'encoding'],
  ])('refuses an index with %s', (_, text, reason) => {
    expect(format.convertIndex(text)).toMatchObject({ state: 'rejected', reason });
  });

  it('reads CRLF entries but converts only LF entries', () => {
    const crlf = (value: string) => value.replaceAll('\n', '\r\n');
    const modern = crlf(version + '\n' + heading + okf);
    const parsed = format.parseIndex(crlf(legacy));
    const kbs = [{ slug: 'a', kb: format.parseKb(crlf(header('name: A'))) }];
    expect(format.convertIndex(crlf(legacy))).toMatchObject({ state: 'rejected', reason: 'line-ends', view: { entries: [entry] } });
    expect(format.listView(parsed, kbs)).toEqual({ entries: [entry], skipped: {} });
    expect(completeText(format.convertIndex(modern))).toBe(modern);
    expect(format.parseIndex(null)).toMatchObject({ state: 'absent' });
  });

  it('takes identity from the line start and never from a description or foreign link', () => {
    const text = legacy.replace('Use for A.', 'See **b** and b/KNOWLEDGE.md.') +
      '* [Foreign](../b/KNOWLEDGE.md) - B\n * [Indented](b/KNOWLEDGE.md) - B\n';
    expect(format.parseIndex(text)).toMatchObject({ view: { entries: [{ ...entry, description: 'See **b** and b/KNOWLEDGE.md.' }] } });
  });

  it('rejects a moved marker or heading and a modified foreign line', () => {
    const before = '---\nlicense: Custom\n---\nA note\n' + legacy;
    const rootBlock = '---\nokf_version: "0.3"\nlicense: Custom\n---\n';
    for (const after of [
      '---\nlicense: Custom\nokf_version: "0.3"\n---\nA note\n' + heading + okf,
      rootBlock + heading + 'A note\n' + okf,
      rootBlock + 'A new note\n' + heading + okf,
    ]) expect(format.checkIndexProjection(before, after)).toMatchObject({ ok: false });
  });
});

describe('list consumer', () => {
  it('uses frontmatter for descriptions and index areas, then directories or folder names', () => {
    const parsed = format.parseIndex(legacy + legacy + '- **c** — use/c — Cache C\n- **orphan** — src — Cache only\n');
    const result = format.listView(parsed, [
      { slug: 'b', kb: format.parseKb(header('name: Title B\ndirectories:\n  - src/b\n  - tests/b')) },
      { slug: 'a', kb: format.parseKb(header('name: Title A\ndescription: KB A\ndirectories: [elsewhere]')) },
      { slug: 'a', kb: format.parseKb(header('description: Later')) },
      { slug: 'c', kb: format.parseKb(completeHeader('title: Title C')) },
      { slug: 'd', kb: format.parseKb(completeHeader('title: Title D')) },
      { slug: 'unreadable', kb: format.parseKb('bad') },
      { slug: '../unsafe', kb: format.parseKb(header('description: No')) },
    ], { 'non-regular': 1 });
    expect(result.entries).toEqual([
      { ...entry, description: 'KB A' },
      { slug: 'c', areas: 'use/c', description: 'Cache C' },
      { slug: 'b', areas: 'src/b, tests/b', description: 'Title B' },
      { slug: 'd', areas: 'd', description: 'Title D' },
    ]);
    expect(result.skipped).toMatchObject({ duplicate: 2, frontmatter: 1, slug: 1, 'non-regular': 1 });
    expect(Object.isFrozen(result.entries[0])).toBe(true);
  });

  it('counts ambiguous input and keeps a readable KB without an index', () => {
    const kbs = [{ slug: 'a', kb: format.parseKb(header('name: A\ncategory: [invalid]')) }];
    const result = format.listView(format.parseIndex('- **bad** — amb — one — two\n'), kbs);
    expect(result.entries).toEqual(format.listView(format.parseIndex(null), kbs).entries);
    expect(result.entries).toEqual([{ slug: 'a', areas: 'a', description: 'A' }]);
    expect(result.skipped).toMatchObject({ 'ambiguous-entry': 1 });
  });
});

describe('frozen and tracked corpus', () => {
  const legacyKbs = Array.from(fixture('frontmatter-legacy.txt').matchAll(/^=== ([a-z0-9-]+)\n([\s\S]*?)(?=^=== |(?![\s\S]))/gm));

  it('converts all 44 frozen headers with only the three specified changes', () => {
    expect(legacyKbs).toHaveLength(44);
    for (const [, slug, text = ''] of legacyKbs) {
      const expected = text.replace(/^---\n/, '---\ntype: Feature Knowledge\n')
        .replace(/^name:/m, 'title:').replace(/^category: (.+)$/m, 'tags: [$1]');
      expect(completeText(format.convertKb(text)), slug).toBe(expected);
      expect(format.checkKbProjection(text, expected), slug).toEqual({ ok: true });
    }
  });

  it('preserves every frozen entry and all eleven descriptions on lines above 300 characters', () => {
    const input = fixture('index-legacy.md');
    const descriptions = new Map<string, string>();
    for (const [, slug = '', text = ''] of legacyKbs) {
      const value = viewOf(format.parseKb(text))?.description;
      if (value) descriptions.set(slug, value);
    }
    const expected = version + '\n' + heading + input.replace(/^- \*\*([a-z0-9-]+)\*\* — (.*?) — (.*)$/gm, '* [$2]($1/KNOWLEDGE.md) - $3');
    const text = completeText(format.convertIndex(input, descriptions));
    expect(text).toBe(expected);
    expect(format.checkIndexProjection(input, text, descriptions)).toEqual({ ok: true });
    expect(Buffer.byteLength(input)).toBe(12_665);
    expect(Buffer.byteLength(text)).toBe(12_665 + 49 + 44 * 6);
    expect(text.split('\n').filter((line) => line.length > 300)).toHaveLength(11);
    expect(Buffer.byteLength(fixture('load-steps-legacy.md'))).toBe(2_187);
  });

  it('converts every KB in a temp copy of the tracked corpus and keeps its consumer data', () => {
    const files = execFileSync('git', ['ls-files', '-z', '--', '.devflow/features'], { cwd: root, encoding: 'utf8', timeout: 5_000 })
      .split('\0').filter((file) => /^\.devflow\/features\/[^/]+\/KNOWLEDGE\.md$/.test(file));
    expect(files.length).toBeGreaterThan(0);
    expect(new Set(files.map(dirname)).size).toBe(files.length);
    const temp = mkdtempSync(join(tmpdir(), 'devflow-format-'));
    try {
      for (const file of files) {
        const copy = join(temp, file);
        mkdirSync(dirname(copy), { recursive: true });
        copyFileSync(join(root, file), copy);
        const before = readFileSync(copy);
        const input = format.parseKb(before);
        const converted = format.convertKb(before);
        const after = completeText(converted);
        expect(format.checkKbProjection(before, after), file).toEqual({ ok: true });
        expect(format.convertKb(after), file).toEqual(converted);
        expect(format.convertKb(before), file).toEqual(converted);
        expect(viewOf(converted)?.directories, file).toEqual(viewOf(input)?.directories);
        expect(viewOf(converted)?.description, file).toBe(viewOf(input)?.description);
        expect(viewOf(converted)?.title, file).toBe(viewOf(input)?.title ?? viewOf(input)?.name);
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it('uses no imports or clock and returns frozen results for arbitrary bytes', () => {
    expect(readFileSync(script, 'utf8')).not.toMatch(/\b(?:require|import|Date|performance|hrtime)\b/);
    let state = 123456;
    for (let n = 0; n < 256; n++) {
      const bytes = Uint8Array.from({ length: n }, () => {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        return state >>> 24;
      });
      expect(Object.isFrozen(format.convertKb(bytes)) && format.parseKb(bytes)).toMatchObject({ state: 'rejected' });
      expect(Object.isFrozen(format.convertIndex(bytes)) && format.parseIndex(bytes)).toMatchObject({ state: expect.any(String) });
    }
  });
});
