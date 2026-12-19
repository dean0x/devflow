'use strict';

const TYPE_LINE = 'type: Feature Knowledge';
const ROOT_KEY_LINE = 'okf_version: "0.3"';
const HEADING = '# Feature Knowledge';
const SLUG_PATTERN = Object.freeze(/^[a-z0-9-]{1,50}$/);
const TARGET_PATTERN = /^([^/]+)\/KNOWLEDGE\.md$/;
const BOUNDS = Object.freeze({ headerLines: 64, headerBytes: 8 * 1024, kbBytes: 256 * 1024, indexBytes: 64 * 1024, entryChars: 300 });

const TYPE = TYPE_LINE.slice('type: '.length);
const FRONTMATTER = '---';
const ROOT_LINES = [FRONTMATTER, ROOT_KEY_LINE, FRONTMATTER, ''];
const HEADING_LINES = [HEADING, ''];
const ROOT_BYTES = Buffer.byteLength(ROOT_LINES.join('\n')) + 1;
const HEADING_BYTES = Buffer.byteLength(HEADING_LINES.join('\n')) + 1;
const KEY = /^([A-Za-z_][A-Za-z0-9_-]*):(?:([ \t]+)(.*))?$/;
const COMMENT_OR_BLANK = /^[ \t]*(?:#.*)?$/;
const BAD_YAML_CHAR = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x84\x86-\x9f\ufffe\uffff]/;
const CORE_NULL_BOOL = /^(?:~|null|Null|NULL|true|True|TRUE|false|False|FALSE)$/;
const CORE_NUMBER = /^(?:0x[\da-fA-F]+|0o[0-7]+|[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|\.(?:inf|Inf|INF))|\.(?:nan|NaN|NAN))$/;
const CATEGORY = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const NOT_CONVERTIBLE = /(?:ADR|PF)-\d{3}|:\/\/|^[A-Za-z][A-Za-z0-9+.-]*:\S/;
const LEGACY_ENTRY = /^- \*\*([^*]+)\*\* — (.*)$/;
const OKF_ENTRY = /^[-*] \[([^\[\]]*)\]\(([^)]*)\) - (.*)$/;
const SEPARATOR = ' — ';
const EMPTY_DESCRIPTIONS = new Map();
const ABSENT = Object.freeze({ state: 'absent', readable: false });
const VERIFIED = Object.freeze({ ok: true });
const BAD_PROJECTION = Object.freeze({ ok: false, reason: 'projection' });

function rejected(reason, view, count = 0) {
  return Object.freeze(view === undefined
    ? { state: 'rejected', reason, readable: false }
    : { state: 'rejected', reason, readable: true, view, count });
}

function accepted(state, text, view) {
  return Object.freeze({ state, text, view, readable: true });
}

// A byte reader can pass its buffer without first losing invalid UTF-8 to replacement.
function readInput(input, limit) {
  let text;
  let bytes;
  if (typeof input === 'string') {
    if (input.length > limit) return { error: 'bounds' };
    text = input;
    bytes = Buffer.byteLength(text);
    if (!text.isWellFormed()) return { error: 'encoding' };
  } else if (input instanceof Uint8Array) {
    bytes = input.byteLength;
    if (bytes > limit) return { error: 'bounds' };
    const original = Buffer.from(input);
    text = original.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(original)) return { error: 'encoding' };
  } else {
    return { error: 'encoding' };
  }
  if (bytes > limit) return { error: 'bounds' };
  if (text.startsWith('\uFEFF')) return { error: 'encoding' };
  if (/\r(?!\n)/.test(text)) return { error: 'line-ends' };
  const crlf = text.includes('\r\n');
  const raw = text.split('\n');
  const lines = crlf ? raw.map((line) => line.endsWith('\r') ? line.slice(0, -1) : line) : raw;
  return { text, bytes, crlf, lines, raw };
}

function trimSpace(text) {
  return text.replace(/^[ \t]+|[ \t]+$/g, '');
}

function scalar(raw) {
  if (raw === '') return undefined;
  if (raw.startsWith('"')) {
    if (!/^"(?:[^"\\]|\\["\\])*"$/.test(raw)) return undefined;
    return { kind: 'string', value: raw.slice(1, -1).replace(/\\(["\\])/g, '$1'), raw };
  }
  if (raw.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(raw)) return undefined;
    return { kind: 'string', value: raw.slice(1, -1).replaceAll("''", "'"), raw };
  }
  if (/^[!&*#|>@`%{},\[\]]|^[-?:](?:[ \t]|$)|:(?:[ \t]|$)|[ \t]#/.test(raw)) return undefined;
  return { kind: CORE_NULL_BOOL.test(raw) || CORE_NUMBER.test(raw) ? 'core' : 'string', value: raw, raw };
}

function inlineList(raw) {
  if (!raw.endsWith(']')) return undefined;
  const body = raw.slice(1, -1);
  const items = [];
  // Start a quote only at the start of an item. A plain item can have an apostrophe.
  const item = /"(?:[^"\\]|\\["\\])*"|'(?:[^']|'')*'|[^'",\[\]{}][^,\[\]{}]*/y;
  const space = /[ \t]*/y;
  let cursor = 0;
  for (let n = 0; n <= body.length; n++) {
    space.lastIndex = cursor;
    cursor += space.exec(body)[0].length;
    if (cursor === body.length) return { kind: 'list', items };
    item.lastIndex = cursor;
    const match = item.exec(body);
    if (!match) return undefined;
    const value = scalar(trimSpace(match[0]));
    if (!value) return undefined;
    items.push(value);
    space.lastIndex = item.lastIndex;
    cursor = item.lastIndex + space.exec(body)[0].length;
    if (cursor === body.length) return { kind: 'list', items };
    if (body[cursor] !== ',') return undefined;
    cursor++;
  }
  return undefined;
}

function readHeader(source) {
  const { lines, raw } = source;
  if (lines[0] !== FRONTMATTER) return { error: 'frontmatter' };
  const fields = new Map();
  let bytes = Buffer.byteLength(raw[0]) + (raw.length > 1 ? 1 : 0);
  let emptyField;
  for (let i = 1; i < Math.min(BOUNDS.headerLines, lines.length); i++) {
    const line = lines[i];
    bytes += Buffer.byteLength(raw[i]) + (i < raw.length - 1 ? 1 : 0);
    if (bytes > BOUNDS.headerBytes) return { error: 'bounds' };
    if (line === FRONTMATTER) return { fields, close: i, bytes };
    if (BAD_YAML_CHAR.test(line)) return { error: 'frontmatter' };
    if (COMMENT_OR_BLANK.test(line)) continue;
    if (line.startsWith('  - ') && emptyField) {
      const value = scalar(trimSpace(line.slice(4)));
      if (!value) return { error: 'frontmatter' };
      emptyField.value.items.push(value);
      continue;
    }
    const match = KEY.exec(line);
    if (!match || fields.has(match[1])) return { error: 'frontmatter' };
    const token = trimSpace(match[3] ?? '');
    const value = token === '' ? { kind: 'empty', items: [] }
      : token.startsWith('[') ? inlineList(token) : scalar(token);
    if (!value) return { error: 'frontmatter' };
    const field = { line: i, value };
    fields.set(match[1], field);
    emptyField = value.kind === 'empty' ? field : undefined;
  }
  return { error: lines.length >= BOUNDS.headerLines ? 'bounds' : 'frontmatter' };
}

function stringValue(value) {
  return value?.kind === 'string' && value.value.trim() !== '' ? value.value : undefined;
}

function kbView(fields) {
  const dirs = fields.get('directories')?.value.items ?? [];
  return Object.freeze({
    description: stringValue(fields.get('description')?.value),
    directories: Object.freeze(dirs.map(stringValue).filter((value) => value !== undefined)),
    title: stringValue(fields.get('title')?.value),
    name: stringValue(fields.get('name')?.value),
  });
}

function inspectKb(input) {
  const source = readInput(input, BOUNDS.kbBytes);
  if (source.error) return { result: rejected(source.error) };
  const head = readHeader(source);
  if (head.error) return { result: rejected(head.error) };
  const { fields, close, bytes } = head;
  const view = kbView(fields);
  const type = fields.get('type');
  const name = fields.get('name');
  const category = fields.get('category');
  if ((name && fields.has('title')) || (category && fields.has('tags')) ||
      (type && (!stringValue(type.value) || (type.value.value !== TYPE && (name || category))))) {
    return { result: rejected('conflict', view) };
  }
  if (type && !name && !category) return { result: accepted('complete', source.text, view) };
  if (source.crlf) return { result: rejected('line-ends', view) };
  if ((name && (!view.name || NOT_CONVERTIBLE.test(view.name))) ||
      (category && (!CATEGORY.test(category.value.value ?? '') || CORE_NULL_BOOL.test(category.value.value) ||
        NOT_CONVERTIBLE.test(category.value.value)))) {
    return { result: rejected('value', view) };
  }
  const categoryLine = category ? `tags: [${category.value.raw}]` : undefined;
  const delta = (type ? 0 : Buffer.byteLength(TYPE_LINE) + 1) + (name ? 1 : 0) +
    (category ? Buffer.byteLength(categoryLine) - Buffer.byteLength(source.lines[category.line]) : 0);
  if (close + 1 + (type ? 0 : 1) > BOUNDS.headerLines || bytes + delta > BOUNDS.headerBytes ||
      source.bytes + delta > BOUNDS.kbBytes) {
    return { result: rejected('too-large', view) };
  }
  return { result: accepted('eligible', source.text, view), lines: source.lines, type, name, category, categoryLine };
}

function parseKb(input) {
  return inspectKb(input).result;
}

function convertKb(input) {
  const kb = inspectKb(input);
  if (kb.result.state !== 'eligible') return kb.result;
  const { lines, type, name, category, categoryLine } = kb;
  if (name) lines[name.line] = 'title' + lines[name.line].slice('name'.length);
  if (category) lines[category.line] = categoryLine;
  if (!type) lines.splice(1, 0, TYPE_LINE);
  const output = parseKb(lines.join('\n'));
  return output.state === 'complete' ? output : rejected('projection', kb.result.view);
}

function legacyEntry(line, descriptions) {
  const match = LEGACY_ENTRY.exec(line);
  if (!match || !SLUG_PATTERN.test(match[1])) return undefined;
  const [, slug, rest] = match;
  const first = rest.indexOf(SEPARATOR);
  if (first < 0) return undefined;
  let split = first;
  if (first !== rest.lastIndexOf(SEPARATOR)) {
    const known = descriptions.get(slug);
    if (!known || !rest.endsWith(SEPARATOR + known)) return undefined;
    split = rest.length - known.length - SEPARATOR.length;
  }
  const areas = rest.slice(0, split);
  if (/[\[\]]/.test(areas)) return undefined;
  return Object.freeze({ slug, areas, description: rest.slice(split + SEPARATOR.length) });
}

function okfEntry(match) {
  if (!match) return undefined;
  const target = TARGET_PATTERN.exec(match[2]);
  if (!target || !SLUG_PATTERN.test(target[1])) return undefined;
  return Object.freeze({ slug: target[1], areas: match[1], description: match[3] });
}

function renderEntry({ slug, areas, description }) {
  return `* [${areas}](${slug}/KNOWLEDGE.md) - ${description}`;
}

function inspectIndex(input, descriptions) {
  if (input === null) return { result: ABSENT };
  const source = readInput(input, BOUNDS.indexBytes);
  if (source.error) return { result: rejected(source.error) };
  const { lines } = source;
  const root = lines[0] === FRONTMATTER ? readHeader(source) : undefined;
  if (root?.error) return { result: rejected(root.error) };
  const entries = [];
  const legacy = new Map();
  let firstEntry = -1;
  let heading = -1;
  let badHeadings = 0;
  let ambiguous = 0;
  let invalidTargets = 0;
  for (let i = (root?.close ?? -1) + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line === HEADING) {
      if (heading !== -1 || firstEntry !== -1) badHeadings++;
      heading = i;
    }
    const old = line.startsWith('- **');
    const link = old ? null : OKF_ENTRY.exec(line);
    const entry = old ? legacyEntry(line, descriptions) : okfEntry(link);
    if (!entry) {
      if (old) ambiguous++;
      else if (link) invalidTargets++;
      continue;
    }
    if (firstEntry === -1) firstEntry = i;
    entries.push(entry);
    if (old) legacy.set(i, entry);
  }
  // Foreign links stay byte-identical on writes. The list reader counts their refused targets.
  const view = Object.freeze({ entries: Object.freeze(entries), invalidTargets });
  if (ambiguous) return { result: rejected('ambiguous-entry', view, ambiguous) };
  if (badHeadings) return { result: rejected('heading', view, badHeadings) };
  const addVersion = !root?.fields.has('okf_version');
  const addHeading = heading === -1 && firstEntry !== -1;
  if (!legacy.size && !addVersion && !addHeading) return { result: accepted('complete', source.text, view), heading };
  if (source.crlf) return { result: rejected('line-ends', view) };
  const versionBytes = Buffer.byteLength(ROOT_KEY_LINE) + 1;
  if (addVersion && root && (root.close + 2 > BOUNDS.headerLines || root.bytes + versionBytes > BOUNDS.headerBytes)) {
    return { result: rejected('too-large', view) };
  }
  let bytes = source.bytes + (addVersion ? (root ? versionBytes : ROOT_BYTES) : 0) + (addHeading ? HEADING_BYTES : 0);
  for (const [i, entry] of legacy) bytes += Buffer.byteLength(renderEntry(entry)) - Buffer.byteLength(lines[i]);
  if (bytes > BOUNDS.indexBytes) return { result: rejected('too-large', view) };
  return { result: accepted('eligible', source.text, view), lines, root, addVersion, addHeading, firstEntry, legacy };
}

function parseIndex(input, descriptions = EMPTY_DESCRIPTIONS) {
  return inspectIndex(input, descriptions).result;
}

function convertIndex(input, descriptions = EMPTY_DESCRIPTIONS) {
  const index = inspectIndex(input, descriptions);
  if (index.result.state !== 'eligible') return index.result;
  const { lines, root, addVersion, addHeading, firstEntry, legacy } = index;
  for (const [i, entry] of legacy) lines[i] = renderEntry(entry);
  if (addHeading) lines.splice(firstEntry, 0, ...HEADING_LINES);
  if (addVersion) {
    if (root) lines.splice(1, 0, ROOT_KEY_LINE);
    else lines.unshift(...ROOT_LINES);
  }
  const output = parseIndex(lines.join('\n'));
  return output.state === 'complete' ? output : rejected('projection', index.result.view);
}

// The regular writer owns replacement and deduplication. This operation only appends.
function appendIndexEntry(input, entry) {
  const index = inspectIndex(input, EMPTY_DESCRIPTIONS);
  if (index.result.state === 'rejected') return index.result;
  if (index.result.state !== 'complete') return rejected('incomplete');
  if (!entry || typeof entry.slug !== 'string' || !SLUG_PATTERN.test(entry.slug) ||
      typeof entry.areas !== 'string' || typeof entry.description !== 'string') return rejected('value');
  const { text, view } = index.result;
  if (text.includes('\r\n')) return rejected('line-ends', view);
  if (view.entries.some(({ slug }) => slug === entry.slug)) return rejected('duplicate', view);
  if (entry.areas.length + entry.description.length > BOUNDS.entryChars * 2) return rejected('too-large', view);
  const line = renderEntry(entry);
  if ([...line].length > BOUNDS.entryChars) return rejected('too-large', view);
  if (/[\[\]]/.test(entry.areas) || /[\r\n]/.test(line) || !okfEntry(OKF_ENTRY.exec(line))) return rejected('value', view);
  const heading = index.heading === -1 ? HEADING + '\n\n' : '';
  const output = parseIndex(text + (text.endsWith('\n') ? '' : '\n') + heading + line + '\n');
  return output.state === 'complete' ? output : rejected(output.reason ?? 'projection', view);
}

// Do not feed the converter's output back into itself as a proof. Advance two
// independent cursors and check each permitted edit at its original position.
function checkKbProjection(before, after) {
  const kb = inspectKb(before);
  const output = parseKb(after);
  if (output.state !== 'complete') return BAD_PROJECTION;
  if (kb.result.state === 'complete') return kb.result.text === output.text ? VERIFIED : BAD_PROJECTION;
  if (kb.result.state !== 'eligible') return BAD_PROJECTION;
  const lines = output.text.split('\n');
  let j = 0;
  for (let i = 0; i < kb.lines.length; i++) {
    if (i === 1 && !kb.type && lines[j++] !== TYPE_LINE) return BAD_PROJECTION;
    const old = kb.lines[i];
    const newLine = lines[j++];
    if (i === kb.name?.line) {
      if (newLine?.slice(0, 6) !== 'title:' || newLine.slice(6) !== old.slice(5)) return BAD_PROJECTION;
    } else if (i === kb.category?.line) {
      if (!newLine?.startsWith('tags: [') || !newLine.endsWith(']') ||
          newLine.slice(7, -1) !== kb.category.value.raw) return BAD_PROJECTION;
    } else if (newLine !== old) return BAD_PROJECTION;
  }
  return j === lines.length ? VERIFIED : BAD_PROJECTION;
}

function checkIndexProjection(before, after, descriptions = EMPTY_DESCRIPTIONS) {
  const index = inspectIndex(before, descriptions);
  const output = parseIndex(after);
  if (output.state !== 'complete') return BAD_PROJECTION;
  if (index.result.state === 'complete') return index.result.text === output.text ? VERIFIED : BAD_PROJECTION;
  if (index.result.state !== 'eligible') return BAD_PROJECTION;
  const lines = output.text.split('\n');
  let j = 0;
  if (index.addVersion && !index.root) {
    for (const expected of ROOT_LINES) if (lines[j++] !== expected) return BAD_PROJECTION;
  }
  for (let i = 0; i < index.lines.length; i++) {
    if (i === 1 && index.addVersion && index.root && lines[j++] !== ROOT_KEY_LINE) return BAD_PROJECTION;
    if (i === index.firstEntry && index.addHeading) {
      if (lines[j++] !== HEADING || lines[j++] !== '') return BAD_PROJECTION;
    }
    const entry = index.legacy.get(i);
    const line = lines[j++];
    if (entry) {
      const actual = line?.startsWith('* ') ? okfEntry(OKF_ENTRY.exec(line)) : undefined;
      if (!actual || actual.slug !== entry.slug || actual.areas !== entry.areas ||
          actual.description !== entry.description) return BAD_PROJECTION;
    } else if (line !== index.lines[i]) return BAD_PROJECTION;
  }
  return j === lines.length ? VERIFIED : BAD_PROJECTION;
}

// Ignore cache-only rows. The index orders present KBs and supplies their areas.
function listView(index, kbs, initialSkips = {}) {
  const skipped = Object.assign(Object.create(null), initialSkips);
  const count = (reason, n = 1) => { skipped[reason] = (skipped[reason] ?? 0) + n; };
  const present = new Map();
  for (const { slug, kb } of kbs) {
    if (!SLUG_PATTERN.test(slug)) count('slug');
    else if (!kb.readable) count(kb.reason ?? 'unreadable');
    else if (present.has(slug)) count('duplicate');
    else present.set(slug, kb.view);
  }
  if (index.state === 'rejected' && (!index.readable || index.count)) count(index.reason, index.count);
  if (index.view?.invalidTargets) count('index target', index.view.invalidTargets);
  const entries = [];
  const cached = new Set();
  const add = (slug, kb, cache) => {
    entries.push(Object.freeze({
      slug,
      areas: cache?.areas ?? (kb.directories.join(', ') || slug),
      description: kb.description ?? cache?.description ?? kb.title ?? kb.name ?? '',
    }));
  };
  for (const entry of index.view?.entries ?? []) {
    if (cached.has(entry.slug)) count('duplicate');
    else {
      cached.add(entry.slug);
      const kb = present.get(entry.slug);
      if (kb) {
        add(entry.slug, kb, entry);
        present.delete(entry.slug);
      }
    }
  }
  for (const [slug, kb] of present) add(slug, kb);
  return Object.freeze({ entries: Object.freeze(entries), skipped: Object.freeze(skipped) });
}

module.exports = Object.freeze({
  TYPE_LINE, ROOT_KEY_LINE, HEADING, SLUG_PATTERN, BOUNDS,
  parseKb, convertKb, parseIndex, convertIndex, appendIndexEntry,
  checkKbProjection, checkIndexProjection, listView,
});
