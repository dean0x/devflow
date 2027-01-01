/**
 * Docs guard for the update from version 3 to version 4.
 *
 * A user decides about the update from the docs, so the CLI reference, the README and the change
 * notes must state the same update steps, each breaking change, what stays on disk and the way
 * back. `devflow init` prints a link to the way back, so the heading that the link names must exist.
 *
 * Each check reads one section, found by its heading or its bold lead. A missing section fails.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import * as path from 'path';

import { RETIRED_COMMAND_LINES } from '../../src/cli/commands/retired-commands.js';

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

/** The anchor GitHub makes from a heading. */
function anchorOf(heading: string): string {
  return heading.trim().toLowerCase().replace(/[^a-z0-9 _-]/g, '').replace(/ /g, '-');
}

/** The anchors of every Markdown heading of `doc`. */
function anchorsOf(doc: string): string[] {
  return doc.split('\n').flatMap(line => {
    const heading = /^#{1,6} (.+)$/.exec(line);
    return heading === null ? [] : [anchorOf(heading[1])];
  });
}

const missing = (text: string, facts: ReadonlyArray<readonly [string, RegExp]>): string[] =>
  facts.filter(([, pattern]) => !pattern.test(text)).map(([name]) => name);

const CLI_REFERENCE = read('docs/cli-reference.md');
const upgradeSection = (): string => sectionOf(CLI_REFERENCE, '## Upgrade from version 3', /^## /);
const wayBackSection = (): string => sectionOf(CLI_REFERENCE, '## How to go back to version 3', /^## /);
const breakingChanges = (): string =>
  sectionOf(sectionOf(read('CHANGELOG.md'), '- **Update to version 4.**', /^## /), '- **Update to version 4.**', /^### /);

/** The update steps. The CLI reference and the change notes state each one. */
const UPDATE_STEPS: ReadonlyArray<readonly [string, RegExp]> = [
  ['finish open commands', /Finish open Devflow commands/],
  ['plain init once', /run plain `devflow init` one time/],
  ['also when the install stays', /also when you keep your install/],
  ['the archive question and its default', /The default is no/],
  ['open sessions', /[Ff]inish or restart open Claude Code sessions/],
  ['what an open session does', /acts as if the tracker is GitHub until it restarts/],
  ['HUD-only update', /`devflow init --hud-only`/],
  ['HUD-only prints less', /does not print the lines on old entries/],
  ['partial installs refuse', /refuse/],
];

/** What the CLI reference says about the files that stay. */
const OLD_DATA_FACTS: ReadonlyArray<readonly [string, RegExp]> = [
  ['main checkout', /main checkout/],
  ['curation folder', /`\.devflow\/curation\/`/],
  ['old ledger folder', /`\.devflow\/learning\/`/],
  ['backup folders', /`\.devflow\/learning\.backup-\*`/],
  ['memory folder', /`\.devflow\/memory\/`/],
  ['the queue file', /`\.pending-turns\.jsonl`/],
  ['overflow files', /`\.pending-turns\.jsonl\.overflow-\*`/],
  ['queue temp files', /`\.pending-turns\.jsonl\.tmp\.<pid>`/],
  ['rejected rows', /`\.pending-turns\.rejected\.jsonl`/],
  ['claimed batch', /`\.pending-turns\.processing`/],
  ['claimed marker', /`\.pending-turns\.processing\.claimed`/],
  ['merge file', /`\.pending-turns\.processing\.merge`/],
  ['batch temp files', /`\.pending-turns\.processing\.tmp\.<pid>`/],
  ['merging files', /`\.pending-turns\.jsonl\.merging-\*`/],
  ['swept files', /`\.pending-turns\.jsonl\.swept-\*`/],
  ['batch merging files', /`\.pending-turns\.processing\.merging-\*`/],
  ['batch swept files', /`\.pending-turns\.processing\.swept-\*`/],
  ['what the archive reads', /reads `decisions\.md` and `pitfalls\.md`/],
  ['no backup, no tracked folder', /no backup folder and no folder that git tracks/],
  ['project set to no', /`devflow archive --enable --project`/],
  ['the one way the folders are deleted', /[Oo]nly a full `devflow uninstall`[^\n]*project clean-up/],
  ['tracked folders stay', /never deletes a folder that git tracks/],
  ['own skill copy', /`~\/\.devflow\/skills\/apply-decisions\/`/],
  ['no lessons', /no lessons from earlier sessions/],
  ['team settings', /team can forbid the archive/],
  ['archive state', /`devflow archive --status`/],
  ['API key', /API key[^\n]*search of old entries still works/],
];

const WAY_BACK_FACTS: ReadonlyArray<readonly [string, RegExp]> = [
  ['archive off first', /Run `devflow archive --disable`/],
  ['no uninstall', /Do not run `devflow uninstall`/],
  ['the copy of choices', /3\.34/],
  ['what the copy lacks', /does not hold your agent models or your proxy routes/],
  ['the version', /the last 3\.x version/],
  ['its init', /`devflow init`/],
];

/** Each break, as the change notes name it. */
const BREAKS: ReadonlyArray<readonly [string, RegExp]> = [
  ['working memory', /`devflow memory`/],
  ['ambient mode', /`devflow ambient`/],
  ['curation command', /`devflow curation`/],
  ['Curate agent', /Curate agent/],
  ['apply-decisions skill', /`apply-decisions`/],
  ['capture hooks', /capture hooks/],
  ['Refactor agent', /Refactor agent/],
  ['old setting name', /`features\.learning`/],
  ['scope option', /`init --scope user`/],
  ['Node version', /22\.22/],
];

describe('update docs', () => {
  it('the link that init prints names a heading of the CLI reference', () => {
    const link = /\/blob\/main\/(\S+)#([a-z0-9-]+)/.exec(RETIRED_COMMAND_LINES.updateFacts);
    expect(link, 'init prints no link to the way back').not.toBeNull();
    const [, file, anchor] = link ?? [];
    expect(file).toBe('docs/cli-reference.md');
    expect(anchorsOf(read(file)).filter(found => found === anchor)).toHaveLength(1);
  });

  it.each([
    ['CLI reference', upgradeSection, UPDATE_STEPS],
    ['change notes', breakingChanges, UPDATE_STEPS],
    ['CLI reference on the files that stay', upgradeSection, OLD_DATA_FACTS],
    ['way back', wayBackSection, WAY_BACK_FACTS],
    ['change notes on each break', breakingChanges, BREAKS],
  ])('the %s states each fact', (_name, text, facts) => {
    expect(missing(text(), facts)).toEqual([]);
  });

  it('the README states the update steps and links the rest', () => {
    const update = sectionOf(read('README.md'), '**Upgrade from version 3.**', /^$/);
    expect(missing(update, [
      ['plain init once', /run plain `devflow init` one time/],
      ['also when the install stays', /also when you keep your install/],
      ['HUD-only update', /`devflow init --hud-only`/],
      ['open sessions', /[Ff]inish or restart open Claude Code sessions/],
      ['the upgrade section', /docs\/cli-reference\.md#upgrade-from-version-3\)/],
      ['the way back', /docs\/cli-reference\.md#how-to-go-back-to-version-3\)/],
    ])).toEqual([]);
  });

  it('a missing heading, a missing fact and a missing section fail', () => {
    expect(anchorsOf('## How to go back\n')).not.toContain('how-to-go-back-to-version-3');
    expect(anchorsOf('## How to go back to version 3\n')).toContain('how-to-go-back-to-version-3');
    expect(missing('Run `devflow archive --disable`.', WAY_BACK_FACTS)).toContain('no uninstall');
    expect(() => sectionOf('# Title\n', '## Upgrade from version 3', /^## /)).toThrow('no line starts with');
  });
});
