/**
 * Docs guard for the optional session archive (#927).
 *
 * A user decides about the archive from the docs, so the docs must state the loss, the limits and the
 * way back. Each check reads one section, found by its heading or its bold lead:
 *
 *   - The CLI reference documents each switch that the command has, and each fact of FACTS.
 *   - The privacy page and the CHANGELOG entry state the facts that a user needs before a yes.
 *   - The three features that version 4.0.0 removes each say so in the CLI reference.
 *
 * The CHANGELOG entry is found by its title, never by the Unreleased label, so the guard keeps passing
 * after a release renames that heading. A missing section fails the test, and the fact collector is
 * shown to fail on a section with one fact removed.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import * as path from 'path';

import { archiveCommand } from '../../src/cli/commands/archive.js';
import { ARCHIVE_LESSONS_VERSION } from '../../src/cli/commands/init-seed.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');

/** The text from the line that starts with `start` to the next line that matches `end`. */
function sectionOf(doc: string, start: string, end: RegExp): string {
  const lines = doc.split('\n');
  const first = lines.findIndex(line => line.startsWith(start));
  if (first === -1) throw new Error(`no line starts with: ${start}`);
  const length = lines.slice(first + 1).findIndex(line => end.test(line));
  return lines.slice(first, length === -1 ? undefined : first + 1 + length).join('\n');
}

const CLI_REFERENCE = read('docs/cli-reference.md');
const cliSection = (name: string): string => sectionOf(CLI_REFERENCE, `## ${name}`, /^## /);
const ARCHIVE_SECTION = cliSection('Unified long-term memory');
const PRIVACY = read('docs/privacy.md');
const PRIVACY_SECTION = sectionOf(PRIVACY, '## Unified long-term memory', /^## /);
const PRIVACY_ARCHIVE = [
  PRIVACY_SECTION,
  sectionOf(PRIVACY, '**Unified long-term memory.**', /^$/),
].join('\n');
const CHANGELOG = read('CHANGELOG.md');
const CHANGELOG_ENTRY = [
  sectionOf(CHANGELOG, '- **Optional session archive**', /^(?:- |#)/),
  sectionOf(CHANGELOG, '- **Version 4.0.0 removes', /^(?:- |#)/),
].join('\n');

interface Fact {
  readonly name: string;
  readonly pattern: RegExp;
}

/** What a user must know before a yes. The privacy page and the CHANGELOG state these too. */
const DECISION_FACTS: readonly Fact[] = [
  { name: 'off by default', pattern: /off by default/i },
  { name: 'the way to turn it on', pattern: /devflow archive --enable/ },
  { name: 'the loss with a deleted clone', pattern: /Deletion of a clone deletes its (?:archive )?store/ },
  { name: 'the parts that 4.0.0 removes', pattern: /4\.0\.0 removes working memory, curation and ambient mode/ },
  { name: 'no lessons with only an API key', pattern: /API key/ },
  { name: 'no Windows support', pattern: /Windows/ },
  { name: 'no archive without Git', pattern: /folders? without Git/ },
  { name: "Claude Code's own memory", pattern: /Claude Code's own memory stays as you set it/ },
];

const OLD_FOLDERS: Fact = {
  name: 'both old folders stay',
  pattern: /old decisions and pitfalls[^\n]*`\.devflow\/curation\/`[^\n]*`\.devflow\/learning\/`/,
};

/** The CHANGELOG does not name the older folder, because a guard keeps the old feature word out of new text. */
const OLD_FOLDERS_CHANGELOG: Fact = {
  name: 'both old folders stay',
  pattern: /old decisions and pitfalls[^\n]*`\.devflow\/curation\/` or its older folder/,
};

const CLAUDE_REQUIREMENT: Fact = {
  name: 'the minimum Claude Code version and PATH requirement',
  pattern: /Claude Code 2\.1\.286 or later, with `claude` on PATH/,
};

const WAY_BACK: Fact = {
  name: 'the way back to an older version',
  pattern: /To go back to an older version[^\n]*devflow archive --disable[^\n]*install that version and run `devflow init`/,
};

const REFERENCE_FACTS: readonly Fact[] = [
  ...DECISION_FACTS,
  OLD_FOLDERS,
  CLAUDE_REQUIREMENT,
  { name: 'the store path', pattern: /`\.git\/archive-store\/`/ },
  { name: 'secrets can stay', pattern: /Redaction cannot find each secret/ },
  { name: 'no time limit', pattern: /no time limit/ },
  { name: 'reuse of saved copies', pattern: /If you turn it back on, it can learn from the saved copies/ },
  { name: 'one MCP process and hook time', pattern: /One MCP server process starts per session\. Archive hooks add time/ },
  { name: 'lesson context and recall guide', pattern: /up to 4,400 characters of lesson context and a short recall guide/ },
  { name: 'call limit', pattern: /at most one call in 30 minutes and ten calls in 24 hours/ },
  { name: 'token limit', pattern: /150,000 input and output tokens for each project and UTC day/ },
  { name: 'the next session in this project', pattern: /If setup succeeds where you say Yes, the archive stores the next session in that project/ },
  { name: 'the first session in other projects', pattern: /In each other project, the first session sets it up\. The archive stores the next session, not the first/ },
  { name: 'the first start after failed setup', pattern: /the next session start can record a code but shows no archive notice/ },
  { name: 'unsupported Git layouts', pattern: /submodules, separate Git folders or bare repositories/i },
  { name: 'the manual restore', pattern: /names the file and the key/ },
  { name: 'the manual restore after store deletion', pattern: /deleted the store by hand, remove `features\.curation` from `\.devflow\/config\.json`/ },
  WAY_BACK,
  { name: 'the emergency stop', pattern: /delete `~\/\.devflow\/archive\/consent\.json`/ },
  { name: 'uninstall keeps the stores', pattern: /uninstall[^\n]*keeps each store/i },
];

const missing = (text: string, facts: readonly Fact[]): string[] =>
  facts.filter(fact => !fact.pattern.test(text)).map(fact => fact.name);

describe('session archive docs', () => {
  it('the CLI reference documents each switch of the command', () => {
    const switches = archiveCommand.options.map(option => option.long ?? option.flags);
    expect(switches.length).toBeGreaterThan(0);
    expect(switches.filter(name => !ARCHIVE_SECTION.includes(name))).toEqual([]);
  });

  it.each([
    ['CLI reference', ARCHIVE_SECTION, REFERENCE_FACTS],
    ['privacy page', PRIVACY_ARCHIVE, [...DECISION_FACTS, OLD_FOLDERS, CLAUDE_REQUIREMENT]],
    ['init reference', sectionOf(read('docs/reference/init.md'), '**Unified long-term memory wizard step.**', /^\*\*/u), [CLAUDE_REQUIREMENT]],
    ['CHANGELOG entry', CHANGELOG_ENTRY, [...DECISION_FACTS, OLD_FOLDERS_CHANGELOG, WAY_BACK]],
  ])('the %s states each fact', (_name, text, facts) => {
    expect(missing(text, facts)).toEqual([]);
  });

  it('the privacy page states the consent policy for this release', () => {
    const optInOnly = /\bopt-in only\b/i;
    if (ARCHIVE_LESSONS_VERSION === '') {
      expect(PRIVACY_SECTION).toMatch(optInOnly);
    } else {
      expect(PRIVACY_SECTION, 'Describe when Recommended can turn Unified long-term memory on').not.toMatch(optInOnly);
      expect(PRIVACY_SECTION).toMatch(/\bRecommended\b[^.\n]*\bturns? it on\b/i);
    }
  });

  it.each(['Working Memory', 'Curation', 'Ambient Mode'])('the %s section says that 4.0.0 removes it', name => {
    expect(cliSection(name)).toMatch(/Version 4\.0\.0 removes [^\n]*\[Unified long-term memory\]\(#unified-long-term-memory\)/);
  });

  it('the uninstall section says what stays', () => {
    expect(cliSection('Uninstall')).toMatch(/\*\*Unified long-term memory\.\*\*[^\n]*keeps each store[^\n]*Deletion of a clone deletes its store/);
  });

  it('a missing fact and a missing section fail', () => {
    for (const fact of REFERENCE_FACTS) {
      const damaged = ARCHIVE_SECTION.replace(new RegExp(fact.pattern.source, `${fact.pattern.flags}g`), '');
      expect(missing(damaged, REFERENCE_FACTS), fact.name).toContain(fact.name);
    }
    expect(() => sectionOf('# Title\n', '## Session Archive', /^## /)).toThrow('no line starts with');
  });
});
