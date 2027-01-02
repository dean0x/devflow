#!/usr/bin/env node
// src/assets/scripts/plan-files.cjs
//
// The checks a command makes before it writes under <root>/.devflow/docs: claim a run folder
// (/plan, /code-review, /bug-analysis, /research) or the design folder (/plan), check one
// plan or design path before it is written, save complete reports, check the Overview and
// Size forecast line of design file text (/plan), hash a plan file (/implement), and
// list reviews for the current branch. The name comes from its first user, /plan. Installed as a top-level
// sibling of resolve-settings.cjs under ~/.devflow/scripts/, and it requires that file,
// lib/project-config.cjs and hooks/lib/tracked-areas.cjs: claim, check and collect use gitToplevel
// from resolve-settings.cjs, which also supplies defaultExec. The bounded plan file
// read is lib/project-config.cjs's (readBoundedRegularFile), and the `.devflow` folder
// spellings and the git environment without redirects are tracked-areas.cjs's
// (DEVFLOW_SPELLINGS, gitEnvWithoutRedirects). The script holds no other judgment
// and writes only claim folders, private report copies, final reports and temporary folders beside runs.
// The command must reuse the exact claimed run path. The script does not know which run it claimed.
// No network.
//
// Usage: node plan-files.cjs claim
//        node plan-files.cjs claim reviews|bug-analysis <branch-slug>
//        node plan-files.cjs claim research <topic-slug>
//        node plan-files.cjs claim design
//        node plan-files.cjs check <path>
//        node plan-files.cjs collect <run-dir> [--head <commit>] <name>=<value> ...
//        node plan-files.cjs locate <commit> <file>:<line> ...
//        node plan-files.cjs store   (hook JSON on stdin)
//        node plan-files.cjs forecast <file>
//        node plan-files.cjs hash <file>
//        node plan-files.cjs list reviews open|resolved
//        node plan-files.cjs list reviews open --stamp <stamp>
//
// Except for collect, locate and store, stdout on success is exactly one line, ended by "\n":
//   claim  RUN_DIR=<absolute path>   a new stamp folder (YYYY-MM-DD_HHMM) under
//                                    <root>/.devflow/docs/plan, or under
//                                    <root>/.devflow/docs/<family>/<slug>; the root is the git
//                                    toplevel of the working directory, or outside a checkout,
//                                    for a <family> claim only, the working directory itself;
//                                    no title enters the path
//   claim design  DIR=<absolute path>  the folder <root>/.devflow/docs/design
//   check  OK=<path>                 <path> may be written: a new <word>-<n>.md file in a
//                                    stamp folder under the root's own plan folder, or a new
//                                    design file in the root's own design folder
//   forecast  OK=<file>              the design file opens with its Overview section, and
//                                    its Implementation Plan section ends with the Size
//                                    forecast total line
//   hash   SHA256=<hex>              the sha256 of a regular file
//   list   COUNT=<n> STAMPS=<m> DIR=<absolute path|none>
//                                    counts for the current branch; the path is last
//
// `list reviews` counts real stamp folders in STAMPS. COUNT includes only stamps that are not
// in the future and have a readable summary: a non-empty review summary for `open`, or a
// resolution summary for `resolved`. DIR is the newest counted folder, or `none` if there
// is no match or the newest open match has a resolution. `open --stamp` selects that
// complete review, even if resolved, but refuses a future or absent stamp.
// A stamp is a local wall-clock name, so it is compared with the clock as a UTC instant,
// never as local time (MAX_ZONE_OFFSET_MS, D-STAMP-UTC-BOUND): a stamp is in the future when
// its fields, read as UTC and less 14 hours, are later than now (for `COUNT`, later than now
// plus 10 minutes). A stamp that is not a real date is never counted and never selected.
// The walk does not follow links or read the git index. It refuses more than 1,000 entries.
//
// `claim` refuses a root whose path holds a character that `check` refuses. It walks each
// folder below the root with lstat: each is absent or a real folder, never a link. It makes
// each missing folder on its own, never recursively, then the stamp folder with a plain
// mkdir. A clash is retried once with seconds in the stamp (YYYY-MM-DD_HHMMSS); a second
// failure is an error. A branch slug matches ^[A-Za-z0-9._-]{1,200}$ and is not `.` or `..`;
// a topic slug matches ^[a-z0-9-]{1,50}$. `claim design` makes no stamp folder.
//
// `check` refuses a path unless: it is absolute with no `.`, `..` or empty part; it holds
// none of ' " $ ` \ * ? [ ] { } and no control character; <root> is its own git toplevel;
// each folder below <root> stands as a real folder, never a link (a `claim` made them);
// nothing stands at the path (a dangling link counts); and it has one of two shapes:
//   - a report: its name matches <letters>-<1 to 3 digits>.md, its folder is a stamp, the
//     folder above that is <root>/.devflow/docs/plan, and git tracks nothing under the plan
//     folder;
//   - a design file: its folder is <root>/.devflow/docs/design and its name is
//     <name>.<stamp>.md, <name> being a letter or digit, then letters, digits, `.`, `_`, `-`.
//
// A report claim arms private copies for its session. `store` silently accepts hook JSON on stdin
// and keeps the first report text for each agent. A different reply cancels the copy.
// `collect` requires a real run folder under the git toplevel, or under the cwd outside git.
// It permits only single-link regular files with a preparatory, report, staging or cut name of the family.
// Each pair stands alone: an unknown, repeated or malformed name gets its own refusal, and the call
// still saves the other reports. A call permits up to 42 pairs.
// Each final name must be absent. A source copy requires an absent staging name. An @written
// pair requires a regular, single-link staging file. A refusal keeps readable source bytes
// as {name}.md.cut, or leaves the source in place if it cannot save that file. Without
// @written, a refusal leaves a standing stage in place and names it. KEPT warns if the next
// run can delete the named source copy.
// Collect removes outer blank lines, one matching outer fence pair and one two-space frame.
// It can omit one non-blank line before the first report start line.
// It does not omit a report start line or a line with report or fence markers.
// If it omits text, it requires one start outside code fences and prints a short note.
// It checks the title, start and end lines, body, fences and any review or bug-analysis anchors.
// It saves through the end line. It drops blank lines and platform trailers with no note.
// A second report start line after the end line prevents the save.
// For other text after the end line, it prints a short note. If that text has report structure,
// it first saves the exact source as {name}.md.cut beside the report.
// Stdout gives one closed answer per pair. Refusal details and notes go to stderr.
//
// `locate` tests each location against the files of one commit, never the working tree: the
// file is there and the line, or each end of a `<line>-<line>` range, is inside it. Stdout has
// one line per location, in argument order: `<location>: ok` or
// `<location>: needs a check (<reason>)`. A location that fails does not change the exit code.
// `collect --head <commit>` makes the same test for the title location of each anchored
// finding. It keeps a finding that fails and adds one `Needs a check: <reason>` line below its
// title (D-LOCATION-MARK).
//
// Only the plan folder has the tracking rule: a team may commit reviews, bug analyses,
// research and design files. Its question is asked without regard to letter case: a
// tracked `.DEVFLOW/docs/plan`, `.devflow/docſ/plan` or `.devﬂow/docs/plan` entry counts, as
// a case-folding file system opens it as the plan folder.
//
// `hash` refuses a path unless it is absolute with the same character rule, and lstat shows
// a regular file (never a link) of at most MAX_HASH_BYTES. The bytes come from one open of the
// file with no link followed and no wait on a FIFO, checked again by fstat
// (readBoundedRegularFile of lib/project-config.cjs), so the file hashed is the file checked.
//
// `forecast` reads the file as `hash` does. Lines inside code fences are never a heading. It
// refuses the file unless: its first `## ` heading is `## Overview` (`## 1. Overview` also
// counts); it has exactly one `## Implementation Plan` heading (`## 4. Implementation Plan`
// also counts); and the last non-blank line before the next `## ` heading
// (or the end of the file) is the total line `Size forecast: files a-b, added a-b, removed a-b,
// commits a-b`, with whole numbers, a <= b. Per-PR lines in the same shape may come before it.
// When the Overview rule and a Size forecast rule both fail, the one reason line names both.
//
// On a whole-call failure stdout stays empty, stderr holds one reason line, and the exit
// code is not 0. A collect refusal for one name does not change the exit code.
//
// Exit codes:
//   0  done — the line above
//   1  usage error
//   2  input refused — an argument, path, folder, file or git index fails a rule above
//   4  internal error — or git did not answer, a read failed, or a folder could not be made
//   (the numbers match resolve-root.cjs; 3 and 5 are never emitted)
//
// Design constraints (shared with resolve-root.cjs):
//   - main() returns {code, line} and never calls process.exit or throws; the single
//     `require.main === module` boundary is the only stdout write and the only exitCode
//     assignment
//   - every subprocess is spawned with an argv array (never a shell), stdin ignored and a
//     maxBuffer, with no time limit
//   - a process that runs as the user can change a path between the check and the write;
//     such a process already runs as the user, and the hooks take the same stance
//   - tests inject the clock, the exec and the working directory

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const projectConfig = require('./lib/project-config.cjs');
const settings = require('./resolve-settings.cjs');
const { gitSpelling } = settings;
const trackedAreas = require('./hooks/lib/tracked-areas.cjs');

const EXIT_CODES = Object.freeze({
  OK: 0,
  USAGE: 1,
  REFUSED: 2,
  INTERNAL_ERROR: 4,
});

const USAGE = 'usage: node plan-files.cjs claim [reviews|bug-analysis|research <slug> | design] | check <path> | collect <run-dir> [--head <commit>] <name>=<value> ... | locate <commit> <file>:<line> ... | store | forecast <file> | hash <file> | list reviews open|resolved | list reviews open --stamp <stamp>';

/** The plan folder, relative to the root. */
const PLAN_PATHSPEC = '.devflow/docs/plan';

/** The folders below the root that lead to the plan run folders, in walk order. */
const PLAN_PARTS = Object.freeze(PLAN_PATHSPEC.split('/'));

/** The folders below the root that lead to the design files, in walk order. */
const DESIGN_PARTS = Object.freeze(['.devflow', 'docs', 'design']);

/** A branch slug: the branch name with each `/` made `-` (docs-framework, Branch Slugs). */
const BRANCH_SLUG_RE = /^[A-Za-z0-9._-]{1,200}$/;

/** A topic slug, as a command made it in prose (docs-framework, Topic Slugs). */
const TOPIC_SLUG_RE = /^[a-z0-9-]{1,50}$/;

/** The run-folder families below <root>/.devflow/docs that take a slug, each with its slug rule. */
const SLUG_FAMILIES = Object.freeze({
  reviews: BRANCH_SLUG_RE,
  'bug-analysis': BRANCH_SLUG_RE,
  research: TOPIC_SLUG_RE,
});

const RESEARCH_TRUST = Object.freeze({
  codebase: 'trusted', external: 'untrusted', market: 'untrusted', competitor: 'untrusted', technology: 'mixed',
});
const REPORT_SUMMARIES = Object.freeze({
  reviews: 'review-summary', 'bug-analysis': 'bug-analysis-summary', research: 'research-summary',
});
const LANGUAGE_FOCUSES = Object.freeze(['typescript', 'react', 'accessibility', 'ui-design', 'go', 'java', 'python', 'rust']);
const REPORT_NAMES = Object.freeze({
  reviews: Object.freeze([
    'security', 'architecture', 'performance', 'complexity', 'consistency', 'regression', 'testing', 'reliability',
    ...LANGUAGE_FOCUSES, 'database', 'dependencies', 'documentation', 'compliance', REPORT_SUMMARIES.reviews,
  ]),
  'bug-analysis': Object.freeze(['security', 'functional', 'integration', 'usability', REPORT_SUMMARIES['bug-analysis']]),
  research: Object.freeze([...Object.keys(RESEARCH_TRUST), REPORT_SUMMARIES.research]),
});
const REPORT_PREPARATORY_FILES = Object.freeze({
  reviews: Object.freeze([
    'diff.patch', ...LANGUAGE_FOCUSES.map(name => `diff-${name}.patch`), 'paths.txt', 'pr-description.txt', 'prior-resolutions.txt',
  ]),
  'bug-analysis': Object.freeze([
    'pr-description.txt', 'static-findings.md', 'semgrep.part', 'semgrep.sarif', 'snyk-all.json', 'snyk.sarif', 'changed.z',
    'findings.tsv', 'findings-semgrep.tsv', 'findings-snyk.tsv', 'findings-codeql.tsv', 'findings-top.tsv', 'codeql.sarif', 'codeql.log',
  ]),
  research: Object.freeze([]),
});

/** @typedef {keyof typeof REPORT_NAMES} ReportFamily */
/** @typedef {{ start: readonly (string | RegExp)[], end: string, anchored: boolean }} ReportFormat */

/** Start and end lines for each kind. Only the focus titles ignore letter case. */
const REPORT_FORMATS = Object.freeze({
  review: reportFormat([/^# (.{1,80}) Review Report(?![\s\S])/iu], '<!-- end of review report -->', true),
  'review-summary': reportFormat(['# Code Review Summary'], '<!-- end of review summary -->'),
  'bug-analysis': reportFormat([/^# (.{1,80}) Bug Analysis(?![\s\S])/iu], '<!-- end of bug analysis report -->', true),
  'bug-analysis-summary': reportFormat(['# Bug Analysis Summary'], '<!-- end of bug analysis summary -->'),
  research: Object.freeze(Object.fromEntries(Object.entries(RESEARCH_TRUST).map(([name, tier]) => [
    name, reportFormat([`<!-- trust: ${tier} -->`, /^# /], '<!-- end of research report -->'),
  ]))),
  'research-summary': reportFormat(['# Research Summary'], '<!-- end of research summary -->'),
});
const REPORT_FORMAT_LIST = Object.freeze(Object.values(REPORT_FORMATS)
  .flatMap(format => 'start' in format ? [format] : Object.values(format)));

/**
 * @param {(string | RegExp)[]} start
 * @param {string} end
 * @param {boolean} [anchored]
 * @returns {ReportFormat}
 */
function reportFormat(start, end, anchored = false) {
  return Object.freeze({ start: Object.freeze(start), end, anchored });
}

/**
 * The plan folder in every spelling a case-folding file system opens as PLAN_PATHSPEC, each a
 * literal path matched without regard to ASCII letter case: an index entry at the folder, or
 * anywhere below it, matches. git's `icase` folds ASCII letters only, but APFS (the macOS
 * default) also folds U+FB02 to "fl" and U+017F to "s", so `.devﬂow` (DEVFLOW_SPELLINGS of
 * tracked-areas.cjs) and `docſ` open the same folders. The code is written with escapes, so
 * each code point is named.
 */
const DOCS_SPELLINGS = Object.freeze(['docs', 'doc\u{17F}']);
const PLAN_LISTING_PATHSPECS = Object.freeze(
  trackedAreas.DEVFLOW_SPELLINGS.flatMap(dir => DOCS_SPELLINGS.map(docs => ':(icase,literal)' + dir + '/' + docs + '/plan')),
);

/** A character no plan path may hold: shell and glob specials, and any control character (C0 and DEL). */
const PATH_BAD_RE = /['"$`\\*?[\]{}\x00-\x1f\x7f]/;

/** A report file name: lower-case letters, a dash, one to three digits, `.md`. */
const NAME_RE = /^[a-z]+-[0-9]{1,3}\.md$/;

/** A run folder name: a date and a time, with or without seconds. */
const STAMP_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4}(?:[0-9]{2})?$/;

/** A design file name: <name>.<stamp>.md, the name led by a letter or a digit. */
const DESIGN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4}(?:[0-9]{2})?\.md$/;

/** The grammar of a successful answer: one line, an absolute path or a digest, no control character. */
const OUTPUT_RE = /^(?:(?:RUN_DIR|DIR|OK)=(?:[A-Za-z]:)?\/[^\x00-\x1f\x7f]*|SHA256=[0-9a-f]{64}|COUNT=(0|[1-9][0-9]{0,3}) STAMPS=(0|[1-9][0-9]{0,3}) DIR=(none|(?:[A-Za-z]:)?\/[^\x00-\x1f\x7f]*))$/;

/** The heading of the first design file section, with or without its list number. */
const OVERVIEW_HEADING_RE = /^## (?:[0-9]{1,2}\. )?Overview[ \t]*$/;

/** The heading of the design file section that ends with the Size forecast line, with or without its list number. */
const IMPLEMENTATION_PLAN_HEADING_RE = /^## (?:[0-9]{1,2}\. )?Implementation Plan[ \t]*$/;

/** A line that opens or closes a code fence. */
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

/** A line above a title that can hold a finding, a code block, a report marker or a hidden row. */
const REPORT_PREFIX_MARKER_RE = /```|~~~|<!--|\r|\[I[0-9]+\]|confidence/i;

// Match the anchor and line count that /resolve gets from grep.
const REPORT_ANCHOR_RE = /^(?:- )?\*\*\[I([0-9]{1,3})\] /;
const REPORT_CONFIDENCE_RE = /Confidence(?:\*\*)?: ?[0-9]{1,3}%/;
/** The last code span before the confidence of a finding title: its location. */
const TITLE_LOCATION_RE = /`([^`]+)`[^`]*?Confidence(?:\*\*)?: ?[0-9]/;
const LOCATION_RE = /^(.+):([1-9][0-9]{0,8})(?:-([1-9][0-9]{0,8}))?$/;
const COMMIT_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const LOCATE_ANSWER_RE = /^[^\x00-\x1f\x7f]+: (?:ok|needs a check \([a-z0-9 ,]+\))$/;
const MAX_LOCATIONS = 1000;
const LINE_COUNT_MAX_BUFFER = 4 * 1024 * 1024;
const STAGING_EXT = '.md.part';
const CUT_EXT = '.md.cut';
const REPORT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const COPY_ENTRY_RE = /^(?:[A-Za-z0-9_-]{1,64}\.md|\.(?:copy|claim-(-?[0-9]{1,16}))-[0-9a-f]{24}\.tmp)$/;
const MAX_COLLECT_PAIRS = 2 * REPORT_NAMES.reviews.length;
const COLLECT_NAMES = new Set(Object.values(REPORT_NAMES).flat());
/** Stands for a typed name that is not safe to print. */
const INVALID_NAME = '(invalid name)';
const REFUSED_NAME_ANSWER = 'not saved (check failed)';
const COLLECT_ANSWER_RE = /^(?:saved(?: \(format fault\))?|no copy|not saved \((?:no start line|no end line|check failed|write failed)\))$/;
const MAX_COPY_ENTRIES = 1000;
const COPY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_STORE_BYTES = 16 * 1024 * 1024;
const STORE_MAX_WAITS = 1000;
const STORE_WAIT_MS = 10;
const STORE_WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));
const SILENT_OK = Object.freeze({ code: EXIT_CODES.OK, line: '' });

/** @param {unknown} value @returns {value is string} */
function isReportId(value) {
  return typeof value === 'string' && REPORT_ID_RE.test(value);
}

/** What a fenced line counts as: content that is neither blank, a heading nor a forecast line. */
const FENCED_LINE = '(fenced)';

/** The start of a Size forecast line, and the whole line: four ranges of whole numbers. */
const FORECAST_PREFIX = 'Size forecast:';
const FORECAST_RE = /^Size forecast: files (\d{1,9})-(\d{1,9}), added (\d{1,9})-(\d{1,9}), removed (\d{1,9})-(\d{1,9}), commits (\d{1,9})-(\d{1,9})$/;

const MAX_PATH_CHARS = 4096;
const MAX_SEGMENTS = 64;
const MAX_HASH_BYTES = 16 * 1024 * 1024;
const LISTING_MAX_BUFFER = 4096;
const MAX_REVIEW_ENTRIES = 1000;
const REVIEW_CLOCK_SKEW_MS = 10 * 60 * 1000;

/**
 * The largest offset from UTC of a real zone, UTC+14 hours.
 *
 * D-STAMP-UTC-BOUND: a stamp is the local wall-clock name of a claim, and local time is not
 * monotonic (a fall-back repeats an hour, a move west or a session in another zone puts the
 * wall clock hours behind an earlier stamp), so a stamp is never compared with the local
 * clock. Its fields are read as UTC and this offset is taken off, which gives the earliest
 * UTC instant the name can denote. A claim at UTC instant A in a zone at or below this offset
 * has a stamp that reads as at most A + 14 hours, so that earliest instant is at most A, and
 * A is at most now: a real review is never in the future, whatever the zone or the clock did
 * since. A stamp is in the future only when that earliest instant is later than now. The
 * trade-off: a stamp planted up to about 14 hours ahead of now still counts. A far-future
 * stamp stays out.
 */
const MAX_ZONE_OFFSET_MS = 14 * 60 * 60 * 1000;

/** @typedef {Parameters<typeof settings.gitToplevel>[0]} Exec */
/** @typedef {{ code: number, line: string }} Outcome */
/** @typedef {'open' | 'resolved'} ReviewMode */
/** @typedef {{ machineDir?: string | null, sessionId?: string }} CopyContext */
/** @typedef {{ kind: 'collect', target: string, head: string | null, pairs: string[] }} CollectArgs */
/** @typedef {(body: Buffer) => { body: Buffer, note?: string }} LocationMarker */
/** @typedef {'no start line' | 'no end line' | 'check failed' | 'write failed'} CollectReason */

/**
 * @param {unknown} argv  process.argv
 * @returns {{ kind: 'claim', family: string, slug: string } | { kind: 'check' | 'forecast' | 'hash', target: string } | CollectArgs | { kind: 'locate', head: string, locations: string[] } | { kind: 'list', mode: ReviewMode, stamp?: string } | { kind: 'store' | 'usage' }}
 */
function parseArgs(argv) {
  const rest = Array.isArray(argv) ? argv.slice(2) : [];
  if (rest.some(arg => typeof arg !== 'string')) return { kind: 'usage' };
  if (rest.length === 1 && rest[0] === 'claim') return { kind: 'claim', family: 'plan', slug: '' };
  if (rest.length === 2 && rest[0] === 'claim' && rest[1] === 'design') return { kind: 'claim', family: 'design', slug: '' };
  if (rest.length === 3 && rest[0] === 'claim' && Object.prototype.hasOwnProperty.call(SLUG_FAMILIES, rest[1])) {
    return { kind: 'claim', family: rest[1], slug: rest[2] };
  }
  if (rest.length === 2 && (rest[0] === 'check' || rest[0] === 'forecast' || rest[0] === 'hash')) {
    if (settings.isWindowsNetworkPath(rest[1])) return { kind: 'usage' };
    return { kind: rest[0], target: rest[1] };
  }
  if (rest.length === 1 && rest[0] === 'store') return { kind: 'store' };
  const [verb, target, ...operands] = rest;
  if (verb === 'collect') {
    const headed = operands[0] === '--head';
    const head = headed ? operands[1] : null;
    const pairs = headed ? operands.slice(2) : operands;
    if ((head === null || COMMIT_RE.test(head ?? '')) && pairs.length >= 1 && pairs.length <= MAX_COLLECT_PAIRS) {
      if (settings.isWindowsNetworkPath(target)) return { kind: 'usage' };
      return { kind: 'collect', target, head: head ?? null, pairs };
    }
  }
  if (verb === 'locate' && COMMIT_RE.test(target ?? '') && operands.length >= 1 && operands.length <= MAX_LOCATIONS) {
    if (operands.some(location => settings.isWindowsNetworkPath(location))) return { kind: 'usage' };
    return { kind: 'locate', head: target, locations: operands };
  }
  if (rest[0] === 'list' && rest[1] === 'reviews') {
    const mode = rest[2];
    if (rest.length === 3 && (mode === 'open' || mode === 'resolved')) return { kind: 'list', mode };
    if (rest.length === 5 && mode === 'open' && rest[3] === '--stamp') return { kind: 'list', mode, stamp: rest[4] };
  }
  return { kind: 'usage' };
}

/**
 * The drive in front of an absolute path on Windows, as `C:`, or the empty string.
 *
 * @param {string} p
 */
function driveOf(p) {
  return process.platform === 'win32' && /^[A-Za-z]:\//.test(p) ? p.slice(0, 2) : '';
}

/**
 * The parts of an absolute path made of plain names, or null: the path must start with `/`
 * (after its drive, see driveOf), hold no character PATH_BAD_RE names, and have no empty, `.`
 * or `..` part. On Windows, no part holds `:` or ends in a dot or a space.
 *
 * @param {string} p
 * @returns {string[] | null}
 */
function plainParts(p) {
  if (typeof p !== 'string' || p.length > MAX_PATH_CHARS || PATH_BAD_RE.test(p)) return null;
  const below = p.slice(driveOf(p).length);
  if (below.length < 2 || below[0] !== '/') return null;
  const parts = below.slice(1).split('/');
  if (parts.length > MAX_SEGMENTS) return null;
  // Windows drops a dot or a space at the end of a name, and `:` opens a second stream of a file.
  if (process.platform === 'win32' && parts.some(part => /[. ]$|:/.test(part))) return null;
  return parts.some(part => part === '' || part === '.' || part === '..') ? null : parts;
}

/**
 * What stands at `p`, without following a link. Only ENOENT means absent.
 *
 * @param {string} p
 * @returns {'absent' | 'folder' | 'file' | 'other' | 'unreadable'}
 */
function standingAt(p) {
  try {
    const stat = fs.lstatSync(p);
    if (stat.isDirectory()) return 'folder';
    if (stat.isFile()) return 'file';
    return 'other';
  } catch (e) {
    return e?.code === 'ENOENT' ? 'absent' : 'unreadable';
  }
}

/**
 * @param {Exec} exec
 * @param {string} cwd
 * @param {string[]} argv
 */
function localGit(exec, cwd, argv, maxBuffer = LISTING_MAX_BUFFER) {
  return exec('git', argv, {
    cwd,
    env: { ...trackedAreas.gitEnvWithoutRedirects(process.env), GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer,
    windowsHide: true,
    shell: false,
  });
}

/**
 * Whether git tracks anything under the plan folder of `root`, in any spelling a case-folding
 * file system opens (PLAN_LISTING_PATHSPECS). One `git ls-files` over those pathspecs; it
 * reads the index with the repository's fsmonitor command turned off (D-NO-FSMONITOR) and
 * without the variables that redirect git to another repository.
 *   tracked    at least one entry listed, whatever the exit status
 *   untracked  exit 0 with nothing listed
 *   unknown    git did not answer, its listing overflowed, or it exited non-zero with nothing listed
 *
 * @param {Exec} exec
 * @param {string} root
 * @returns {'tracked' | 'untracked' | 'unknown'}
 */
function planTracking(exec, root) {
  const res = localGit(exec, root, ['--no-literal-pathspecs', '-c', 'core.fsmonitor=false', 'ls-files', '-z', '--', ...PLAN_LISTING_PATHSPECS]);
  if (!res || res.error || typeof res.status !== 'number') return 'unknown';
  if (res.stdout && res.stdout.length > 0) return 'tracked';
  return res.status === 0 ? 'untracked' : 'unknown';
}

/**
 * Print one reason line and return the failure outcome.
 *
 * @param {number} code
 * @param {string} reason
 * @returns {{ code: number, line: string }}
 */
function fail(code, reason) {
  process.stderr.write('plan-files: ' + reason + ' — failing closed\n');
  return { code, line: '' };
}

/**
 * The two stamps of a clock reading, minute first, or null when they are not stamps.
 *
 * @param {Date} date
 * @returns {string[] | null}
 */
function stampsOf(date) {
  const two = n => String(n).padStart(2, '0');
  const minute = String(date.getFullYear()).padStart(4, '0') + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate())
    + '_' + two(date.getHours()) + two(date.getMinutes());
  const stamps = [minute, minute + two(date.getSeconds())];
  return stamps.every(s => STAMP_RE.test(s)) ? stamps : null;
}

/**
 * The earliest UTC instant, in milliseconds, that a stamp name can denote (MAX_ZONE_OFFSET_MS,
 * D-STAMP-UTC-BOUND), or null when its fields are not a real date and time: a month 13, a
 * minute 60 and a day 31 of a month of 30 days all fail, and are never rolled over.
 *
 * @param {string} stamp  a name that matches STAMP_RE
 * @returns {number | null}
 */
function earliestInstantOf(stamp) {
  const year = Number(stamp.slice(0, 4));
  const month = Number(stamp.slice(5, 7));
  const day = Number(stamp.slice(8, 10));
  const hour = Number(stamp.slice(11, 13));
  const minute = Number(stamp.slice(13, 15));
  const second = Number(stamp.slice(15, 17));
  const reading = new Date(0);
  reading.setUTCFullYear(year, month - 1, day);
  reading.setUTCHours(hour, minute, second, 0);
  const real = reading.getUTCFullYear() === year && reading.getUTCMonth() === month - 1 && reading.getUTCDate() === day
    && reading.getUTCHours() === hour && reading.getUTCMinutes() === minute && reading.getUTCSeconds() === second;
  return real ? reading.getTime() - MAX_ZONE_OFFSET_MS : null;
}

/**
 * Make `dir` when nothing stands there, then say whether a real folder stands there. A
 * failed or raced mkdir is judged by what stands there afterwards.
 *
 * @param {string} dir
 * @returns {boolean}
 */
function ensureFolder(dir) {
  if (standingAt(dir) === 'absent') {
    try {
      fs.mkdirSync(dir);
    } catch (_) {
      // what stands at `dir` now decides
    }
  }
  return standingAt(dir) === 'folder';
}

/**
 * The folders below the root that a claim walks, in walk order, or null for a slug that its
 * family's rule refuses.
 *
 * @param {string} family  'plan', 'design' or a SLUG_FAMILIES key
 * @param {string} slug
 * @returns {readonly string[] | null}
 */
function claimParts(family, slug) {
  if (family === 'plan') return PLAN_PARTS;
  if (family === 'design') return DESIGN_PARTS;
  if (slug === '.' || slug === '..' || !SLUG_FAMILIES[family].test(slug)) return null;
  return ['.devflow', 'docs', family, slug];
}

/**
 * @param {(file: string, args: string[], opts: object) => any} exec
 * @param {() => Date} now
 * @param {string} cwd
 * @param {string} family  'plan', 'design' or a SLUG_FAMILIES key
 * @param {string} slug
 * @param {CopyContext} copies
 * @returns {{ code: number, line: string }}
 */
function claim(exec, now, cwd, family, slug, copies) {
  const parts = claimParts(family, slug);
  if (parts === null) return fail(EXIT_CODES.REFUSED, 'the ' + family + ' slug breaks its rule');
  const top = settings.gitToplevel(exec, cwd);
  if (top.kind === 'unknown') return fail(EXIT_CODES.INTERNAL_ERROR, 'git did not answer');
  const slugFamily = Object.prototype.hasOwnProperty.call(SLUG_FAMILIES, family);
  if (top.kind === 'none' && !slugFamily) return fail(EXIT_CODES.REFUSED, 'not inside a git repository');
  const root = top.kind === 'none' ? cwd : top.root;
  if (plainParts(root) === null) return fail(EXIT_CODES.REFUSED, 'the root path holds a character that plan paths refuse');
  const date = family === 'design' ? null : now();
  const stamps = date === null ? [] : stampsOf(date);
  if (stamps === null) return fail(EXIT_CODES.INTERNAL_ERROR, 'the clock gave no usable date');
  if (family === 'plan') {
    const tracking = planTracking(exec, root);
    if (tracking === 'tracked') return fail(EXIT_CODES.REFUSED, 'git tracks files under the plan folder');
    if (tracking === 'unknown') return fail(EXIT_CODES.INTERNAL_ERROR, 'git did not answer for the plan folder');
  }
  let dir = root;
  for (const part of parts) {
    dir += '/' + part;
    if (!ensureFolder(dir)) {
      return fail(EXIT_CODES.REFUSED, 'a link or a file stands at, or no folder can be made at, ' + JSON.stringify(dir).slice(0, 300));
    }
  }
  if (family === 'design') return { code: EXIT_CODES.OK, line: 'DIR=' + dir };
  for (const stamp of stamps) {
    const runDir = dir + '/' + stamp;
    try {
      fs.mkdirSync(runDir);
    } catch (_) {
      // a clash: the next stamp has seconds
      continue;
    }
    if (slugFamily && date !== null) armReportCopies(copies, date);
    return { code: EXIT_CODES.OK, line: 'RUN_DIR=' + runDir };
  }
  return fail(EXIT_CODES.INTERNAL_ERROR, 'the run folder could not be made');
}

/** @param {string} dir @param {number} uid @param {boolean} privateMode @param {boolean} [create] */
function ownedFolder(dir, uid, privateMode, create = false) {
  if (create && standingAt(dir) === 'absent') {
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (_) { /* lstat decides */ }
  }
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  return stat?.isDirectory() && stat.uid === uid && (!privateMode || (stat.mode & 0o077) === 0) ? stat : null;
}

/** @param {CopyContext} context @param {boolean} [create] */
function reportCopyFolder({ machineDir, sessionId }, create = false) {
  const uid = process.getuid?.();
  if (uid === undefined || !machineDir || !path.isAbsolute(machineDir) || !isReportId(sessionId)) return null;
  if (ownedFolder(machineDir, uid, false) === null) return null;
  const parent = path.join(machineDir, 'report-copies');
  if (ownedFolder(parent, uid, true, create) === null) return null;
  const dir = path.join(parent, sessionId);
  return ownedFolder(dir, uid, true, create) === null ? null : { parent, dir, uid, sessionId };
}

/** @param {string} dir @param {number} remaining @param {number} [oldBefore] */
function cleanCopies(dir, remaining, oldBefore) {
  if (remaining === 0) return 0;
  const listing = fs.opendirSync(dir);
  try {
    for (; remaining > 0; remaining--) {
      const entry = listing.readSync();
      if (entry === null) break;
      const match = COPY_ENTRY_RE.exec(entry.name);
      if (match === null) continue;
      const file = path.join(dir, entry.name);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) continue;
      const time = match[1] === undefined ? stat.mtimeMs : Number(match[1]);
      if (oldBefore === undefined || time < oldBefore) fs.unlinkSync(file);
    }
    return remaining;
  } finally {
    listing.closeSync();
  }
}

/** @param {NonNullable<ReturnType<typeof reportCopyFolder>>} copies @param {number} remaining @param {number} oldBefore */
function cleanOtherCopySessions(copies, remaining, oldBefore) {
  if (remaining === 0) return;
  const listing = fs.opendirSync(copies.parent);
  try {
    for (; remaining > 0; remaining--) {
      const entry = listing.readSync();
      if (entry === null) break;
      if (!isReportId(entry.name) || entry.name === copies.sessionId) continue;
      const dir = path.join(copies.parent, entry.name);
      const stat = ownedFolder(dir, copies.uid, true);
      if (stat === null || stat.mtimeMs >= oldBefore) continue;
      remaining = cleanCopies(dir, remaining - 1, oldBefore) + 1;
      try { fs.rmdirSync(dir); } catch (_) { /* a fresh marker or a foreign entry keeps the folder */ }
    }
  } finally {
    listing.closeSync();
  }
}

/** @param {CopyContext} context @param {Date} now */
function armReportCopies(context, now) {
  try {
    let remaining;
    // The name supplies the claim time as soon as the marker exists.
    const marker = `.claim-${now.getTime()}-${crypto.randomBytes(12).toString('hex')}.tmp`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const copies = reportCopyFolder(context, true);
      if (copies === null) continue;
      try {
        if (remaining === undefined) {
          remaining = 0; // Do not scan again if the folder disappears mid-scan.
          remaining = cleanCopies(copies.dir, MAX_COPY_ENTRIES);
        }
        fs.writeFileSync(path.join(copies.dir, marker), '', { flag: 'wx', mode: 0o600 });
        fs.utimesSync(copies.dir, now, now);
      } catch (error) {
        if (error?.code !== 'ENOENT') return;
        continue;
      }
      cleanOtherCopySessions(copies, remaining, now.getTime() - COPY_MAX_AGE_MS);
      return;
    }
  } catch (_) { /* a copy is optional; the claim does not depend on it */ }
}

/** Read descriptor 0 directly. Each pass reads a byte, spends a wait, or stops. */
function readStoreInput() {
  const bytes = Buffer.alloc(MAX_STORE_BYTES + 1);
  let total = 0;
  let waits = 0;
  for (let i = 0; i < bytes.length + STORE_MAX_WAITS; i++) {
    try {
      const read = fs.readSync(0, bytes, total, bytes.length - total, null);
      if (read === 0) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, total));
      total += read;
      if (total === bytes.length) return null;
    } catch (error) {
      if (error?.code !== 'EAGAIN' || waits++ >= STORE_MAX_WAITS) return null;
      Atomics.wait(STORE_WAIT_CELL, 0, 0, STORE_WAIT_MS);
    }
  }
  return null;
}

/** @param {string} input */
function parseCopyEvent(input) {
  const event = JSON.parse(input);
  if (!isReportId(event?.agent_id)) return null;
  let text;
  if (event.hook_event_name === 'PostToolUse' && event.tool_name === 'SubagentHandback') {
    text = event.tool_input?.message;
  } else if (event.hook_event_name === 'SubagentStop' && typeof event.permission_mode === 'string' && event.permission_mode !== 'auto') {
    text = event.last_assistant_message;
  }
  if (typeof text !== 'string') return null;
  // A reply with no exact UTF-8 form cancels a copy but cannot create one.
  return { id: event.agent_id, bytes: text.isWellFormed() ? Buffer.from(text, 'utf8') : Buffer.alloc(0) };
}

/** @param {fs.Stats} stat @param {number} uid */
function isPrivateCopy(stat, uid) {
  return stat.uid === uid && stat.nlink === 1 && (stat.mode & 0o777) === 0o600;
}

/** @param {string} file @param {Buffer} bytes @param {number} uid */
function cancelChangedCopy(file, bytes, uid) {
  const old = projectConfig.readBoundedRegularFile(file, MAX_STORE_BYTES, false, stat => isPrivateCopy(stat, uid));
  if (old.kind === 'ok' && (old.bytes.length === 0 || old.bytes.equals(bytes))) return;
  try {
    withCopyTemp(file, Buffer.alloc(0), temp => fs.renameSync(temp, file));
  } catch (_) {
    if (standingAt(file) === 'file') fs.unlinkSync(file);
  }
}

/** @param {string} file @param {Buffer} bytes @param {(temp: string) => void} publish */
function withCopyTemp(file, bytes, publish) {
  const temp = path.join(path.dirname(file), '.copy-' + crypto.randomBytes(12).toString('hex') + '.tmp');
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, bytes);
    } finally {
      fs.closeSync(fd);
    }
    publish(temp);
  } finally {
    try { fs.unlinkSync(temp); } catch (_) { /* rename can consume the temp name */ }
  }
}

/** @param {CopyContext} context */
function storeReportCopy(context) {
  try {
    const folder = reportCopyFolder(context);
    if (folder === null) return SILENT_OK;
    const input = readStoreInput();
    const copy = input === null ? null : parseCopyEvent(input);
    if (copy === null) return SILENT_OK;
    const file = path.join(folder.dir, copy.id + '.md');
    if (standingAt(file) !== 'absent') cancelChangedCopy(file, copy.bytes, folder.uid);
    else if (startsAnyReport(reportFromTitle(reportText(copy.bytes)).text)) {
      try {
        withCopyTemp(file, copy.bytes, temp => fs.linkSync(temp, file));
      } catch (error) {
        if (error?.code === 'EEXIST') cancelChangedCopy(file, copy.bytes, folder.uid);
      }
    }
  } catch (_) { /* a hook never stops the agent or prints text */ }
  return SILENT_OK;
}

/**
 * @param {(file: string, args: string[], opts: object) => any} exec
 * @param {string} target
 * @returns {{ code: number, line: string }}
 */
function check(exec, target) {
  const parts = plainParts(target);
  if (parts === null) return fail(EXIT_CODES.REFUSED, 'the path is not an absolute path of plain names');
  const last = parts.length - 1;
  if (last >= 4 && parts.slice(last - 3, last).join('/') === DESIGN_PARTS.join('/')) {
    if (!DESIGN_NAME_RE.test(parts[last])) return fail(EXIT_CODES.REFUSED, 'the design file name is not <name>.<stamp>.md');
    return checkBelowRoot(exec, target, driveOf(target) + '/' + parts.slice(0, last - 3).join('/'), DESIGN_PARTS, false);
  }
  if (last < 5) return fail(EXIT_CODES.REFUSED, 'the path is not below a checkout root');
  const stamp = parts[last - 1];
  if (!NAME_RE.test(parts[last])) return fail(EXIT_CODES.REFUSED, 'the file name is not <letters>-<number>.md');
  if (!STAMP_RE.test(stamp)) return fail(EXIT_CODES.REFUSED, 'the folder is not a run stamp');
  if (parts.slice(last - 4, last - 1).join('/') !== PLAN_PATHSPEC) {
    return fail(EXIT_CODES.REFUSED, 'the run folder is not under .devflow/docs/plan');
  }
  return checkBelowRoot(exec, target, driveOf(target) + '/' + parts.slice(0, last - 4).join('/'), [...PLAN_PARTS, stamp], true);
}

/**
 * D-OWN-TOPLEVEL: admit a checked path only below real folders in its own git toplevel.
 * The caller supplies the checked absolute path and its folder names. An existing target
 * is allowed only for evidence seed, and only when it is a regular file.
 *
 * @param {Exec} exec
 * @param {string} target
 * @param {string} root
 * @param {readonly string[]} folders
 * @param {boolean} [allowFile]
 * @returns {{ ok: true, standing: 'absent' | 'file' } | { ok: false, code: number, reason: string }}
 */
function checkFolderChain(exec, target, root, folders, allowFile = false) {
  try {
    if (!fs.statSync(root).isDirectory()) return { ok: false, code: EXIT_CODES.REFUSED, reason: 'the root is not a folder' };
  } catch (_) {
    return { ok: false, code: EXIT_CODES.REFUSED, reason: 'the root does not exist' };
  }
  const walked = walkRealFolders(root, folders);
  if (!walked.ok) return { ok: false, code: EXIT_CODES.REFUSED, reason: walked.reason };
  const standing = standingAt(target);
  if (standing !== 'absent' && !(allowFile && standing === 'file')) {
    return { ok: false, code: EXIT_CODES.REFUSED, reason: 'something stands at the path already' };
  }
  const top = settings.gitToplevel((file, args, opts) => exec(file, args, {
    ...opts, timeout: undefined, env: trackedAreas.gitEnvWithoutRedirects(process.env),
  }), root);
  if (top.kind === 'unknown') return { ok: false, code: EXIT_CODES.INTERNAL_ERROR, reason: 'git did not answer' };
  if (top.kind === 'none') return { ok: false, code: EXIT_CODES.REFUSED, reason: 'the root is not inside a git repository' };
  if (top.root !== root) return { ok: false, code: EXIT_CODES.REFUSED, reason: 'the root is not its own git toplevel' };
  return { ok: true, standing };
}

/**
 * @param {string} root
 * @param {readonly string[]} folders
 * @returns {{ ok: true, dir: string } | { ok: false, reason: string }}
 */
function walkRealFolders(root, folders) {
  let dir = root;
  for (const part of folders) {
    dir += '/' + part;
    const standing = standingAt(dir);
    if (standing === 'absent') return { ok: false, reason: 'no run folder was claimed: nothing stands at ' + JSON.stringify(dir).slice(0, 300) };
    if (standing !== 'folder') return { ok: false, reason: 'a link or a file stands at ' + JSON.stringify(dir).slice(0, 300) };
  }
  return { ok: true, dir };
}

/**
 * @param {Exec} exec
 * @param {string} target
 * @param {string} root
 * @param {readonly string[]} folders
 * @param {boolean} planRule
 * @returns {{ code: number, line: string }}
 */
function checkBelowRoot(exec, target, root, folders, planRule) {
  const admitted = checkFolderChain(exec, target, root, folders);
  if (!admitted.ok) return fail(admitted.code, admitted.reason);
  if (planRule) {
    const tracking = planTracking(exec, root);
    if (tracking === 'tracked') return fail(EXIT_CODES.REFUSED, 'git tracks files under the plan folder');
    if (tracking === 'unknown') return fail(EXIT_CODES.INTERNAL_ERROR, 'git did not answer for the plan folder');
  }
  return { code: EXIT_CODES.OK, line: 'OK=' + target };
}

/**
 * Parse the run folder and its family.
 * @param {string} target
 */
function parseReportPath(target) {
  const parts = plainParts(target);
  if (parts === null || parts.length < 6) return null;
  const [devflow, docs, familyName, slug, stamp] = parts.slice(-5);
  if (devflow !== '.devflow' || docs !== 'docs' || !Object.hasOwn(REPORT_NAMES, familyName)) return null;
  const family = /** @type {ReportFamily} */ (familyName);
  const familyParts = claimParts(family, slug);
  if (familyParts === null || !STAMP_RE.test(stamp)) return null;

  const root = driveOf(target) + '/' + parts.slice(0, -5).join('/');
  return { root, folders: [...familyParts, stamp], family };
}

/**
 * List at most one entry beyond the closed set. Do not open any of the files.
 * @param {string} dir
 * @param {ReadonlySet<string>} allowed
 * @returns {boolean}
 */
function containsOnlyReportFiles(dir, allowed) {
  const listing = fs.opendirSync(dir);
  try {
    for (let seen = 0; seen <= allowed.size; seen++) {
      const entry = listing.readSync();
      if (entry === null) return true;
      if (seen === allowed.size || !allowed.has(entry.name)) return false;
      const stat = fs.lstatSync(path.join(dir, entry.name));
      if (!stat.isFile() || stat.nlink !== 1) return false;
    }
    return false;
  } finally {
    listing.closeSync();
  }
}

/** @param {ReportFamily} family */
function reportFileSet(family) {
  const allowed = new Set(REPORT_PREPARATORY_FILES[family]);
  for (const name of REPORT_NAMES[family]) {
    allowed.add(name + '.md');
    allowed.add(name + STAGING_EXT);
    allowed.add(name + CUT_EXT);
  }
  return allowed;
}

/** @param {Exec} exec @param {string} cwd @param {{ root: string, folders: string[] }} parsed */
function reportRunFolder(exec, cwd, parsed) {
  const top = settings.gitToplevel((file, argv, opts) => exec(file, argv, {
    ...opts, env: trackedAreas.gitEnvWithoutRedirects(process.env),
  }), cwd);
  if (top.kind === 'unknown') return /** @type {const} */ ({ ok: false, code: EXIT_CODES.INTERNAL_ERROR, reason: 'git did not answer' });
  const root = top.kind === 'none' ? cwd : top.root;
  if (parsed.root !== root || standingAt(root) !== 'folder') {
    return /** @type {const} */ ({ ok: false, code: EXIT_CODES.REFUSED, reason: 'the path is not under the current real root' });
  }
  const walked = walkRealFolders(root, parsed.folders);
  return walked.ok ? walked : { ...walked, code: EXIT_CODES.REFUSED };
}

/**
 * D-COLLECT-PAIR-ALONE: judge the name of each pair on its own, so a bad name costs only its own report.
 * A name in two pairs is refused in both, because the call does not say which reply is correct.
 * @param {string[]} args @param {readonly string[]} names
 */
function collectPairs(args, names) {
  const parsed = args.map(arg => {
    const eq = arg.indexOf('=');
    return eq < 0 ? { name: arg, value: '' } : { name: arg.slice(0, eq), value: arg.slice(eq + 1) };
  });
  const nameCounts = countEach(parsed.map(pair => pair.name));
  const nameDefect = (/** @type {string} */ name) => {
    if (!names.includes(name)) return `the name is not one of: ${names.join(', ')}`;
    return nameCounts.get(name) === 1 ? null : 'the call has this name more than one time';
  };
  const usable = parsed.filter(pair => nameDefect(pair.name) === null);
  const idCounts = countEach(usable.map(pair => pair.value).filter(value => value !== 'none' && isReportId(value)));
  return parsed.map(({ name, value }) => ({
    label: isReportId(name) ? name : INVALID_NAME, value, defect: nameDefect(name), id: idCounts.get(value) === 1 ? value : null,
  }));
}

/** @param {string[]} values */
function countEach(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

/** @param {Exec} exec @param {string} cwd @param {CollectArgs} args @param {CopyContext} context */
function collectReports(exec, cwd, args, context) {
  const parsed = parseReportPath(args.target);
  if (parsed === null) return fail(EXIT_CODES.REFUSED, 'invalid report path');
  const { family } = parsed;
  const walked = reportRunFolder(exec, cwd, parsed);
  if (!walked.ok) return fail(walked.code, walked.reason);
  const { dir } = walked;
  if (!containsOnlyReportFiles(dir, reportFileSet(family))) {
    return fail(EXIT_CODES.REFUSED, 'the run folder contains a foreign entry');
  }

  const { head } = args;
  const mark = head === null ? null : (/** @type {Buffer} */ body) => markLocations(exec, parsed.root, head, body);
  let folder = null;
  try { folder = reportCopyFolder(context); } catch (_) { /* an unreadable folder has no usable copy */ }
  const uid = process.getuid?.();
  const pairs = collectPairs(args.pairs, REPORT_NAMES[family]);
  if (uid === undefined && pairs.some(({ defect, id }) => defect === null && id !== null)) {
    process.stderr.write('plan-files: Saved report copies do not work on this system.\n');
  }
  const lines = [];
  for (const { label: name, value, defect, id } of pairs) {
    if (defect !== null) {
      lines.push(name + ': ' + collectRefusal(name, 'check failed', defect));
      continue;
    }
    const copy = folder !== null && id !== null ? path.join(folder.dir, id + '.md') : null;
    lines.push(name + ': ' + collectOne(dir, family, name, value === '@written', copy, uid, mark));
  }
  return { code: EXIT_CODES.OK, line: lines.join('\n') };
}

/** @param {string} name @param {CollectReason} reason @param {string} detail */
function collectRefusal(name, reason, detail) {
  process.stderr.write(`plan-files: ${name}: ${detail}\n`);
  return `not saved (${reason})`;
}

/**
 * @param {string} dir @param {ReportFamily} family @param {string} name
 * @param {boolean} written @param {string | null} copy @param {number | undefined} uid
 * @param {LocationMarker | null} mark
 */
function collectOne(dir, family, name, written, copy, uid, mark) {
  const stage = path.join(dir, name + STAGING_EXT);
  const final = path.join(dir, name + '.md');
  const cut = path.join(dir, name + CUT_EXT);
  const source = written ? stage : copy;
  let checked;
  let answer;
  try {
    if (standingAt(final) !== 'absent' || standingAt(stage) !== (written ? 'file' : 'absent')) {
      answer = collectRefusal(name, 'check failed', 'the final or staging path has the wrong state');
    } else {
      if (source === null) return 'no copy';
      checked = readReportSource(source, written, uid);
      const { read, linked, mode } = checked;
      if (!written && (read.kind === 'absent' || linked || (read.kind === 'ok' && read.bytes.length === 0))) return 'no copy';
      answer = read.kind === 'ok'
        ? collectPublish(read.bytes, family, name, written ? stage : null, final, cut, mode, mark)
        : collectRefusal(name, 'check failed', 'the source is not a readable, owned report file');
    }
  } catch (_) {
    answer = collectRefusal(name, 'check failed', 'the report could not be checked');
  }
  if (answer.startsWith('not saved')) {
    if (source !== null) keepRefusedReport(name, source, cut, written, uid, checked);
    if (!written && hasReportText(stage, true, uid)) printKept(name, stage);
  } else if (copy !== null && answer !== 'no copy') {
    try { fs.unlinkSync(copy); } catch (_) { /* cleanup does not change the answer */ }
  }
  return answer;
}

/** @param {fs.Stats} stat @param {boolean} written @param {number | undefined} uid */
function ownsReportSource(stat, written, uid) {
  return written ? stat.nlink === 1 && (uid === undefined || stat.uid === uid) : uid !== undefined && isPrivateCopy(stat, uid);
}

/** @param {string} source @param {boolean} written @param {number | undefined} uid */
function hasReportText(source, written, uid) {
  try {
    const stat = fs.lstatSync(source);
    return stat.isFile() && stat.size > 0 && ownsReportSource(stat, written, uid);
  } catch (_) {
    return false;
  }
}

/** @param {string} name @param {string} kept @param {string} [note] */
function printKept(name, kept, note = '') {
  process.stderr.write(`plan-files: KEPT ${name}: ${JSON.stringify(kept).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}${note}\n`);
}

/** @param {string} source @param {boolean} written @param {number | undefined} uid */
function readReportSource(source, written, uid) {
  let mode = written ? 0 : 0o666 & ~process.umask();
  let linked = false;
  const read = projectConfig.readBoundedRegularFile(source, MAX_STORE_BYTES, false, stat => {
    linked = stat.nlink > 1;
    if (written) mode = stat.mode & 0o777;
    return ownsReportSource(stat, written, uid);
  });
  return { read, linked, mode };
}

/**
 * @param {string} name @param {string} source @param {string} cut
 * @param {boolean} written @param {number | undefined} uid @param {ReturnType<typeof readReportSource> | undefined} checked
 */
function keepRefusedReport(name, source, cut, written, uid, checked) {
  if (!hasReportText(source, written, uid)) return;
  let kept = source;
  try {
    const { read, mode } = checked ?? readReportSource(source, written, uid);
    if (read.kind === 'ok' && read.bytes.length > 0) {
      publishCleanReport(source, cut, read.bytes, mode, true);
      kept = cut;
    }
  } catch (_) { /* keep the source if publication fails */ }
  printKept(name, kept, !written && kept === source ? ' (temporary copy; a new run deletes it)' : '');
}

/**
 * Remove only Git's line terminator. Leave path characters for plainParts to check.
 * @param {Buffer | string | undefined} stdout
 * @returns {string | null}
 */
function gitLine(stdout) {
  if (typeof stdout === 'string') return stdout.replace(/\n$/, '');
  if (!Buffer.isBuffer(stdout)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout).replace(/\n$/, '');
  } catch (_) {
    return null;
  }
}

/**
 * @param {string} dir
 * @returns {{ kind: 'ok', stamps: string[] } | { kind: 'limit' | 'unreadable' }}
 */
function readReviewStamps(dir) {
  try {
    const handle = fs.opendirSync(dir);
    try {
      const stamps = [];
      for (let i = 0; i <= MAX_REVIEW_ENTRIES; i++) {
        const entry = handle.readSync();
        if (entry === null) return { kind: 'ok', stamps };
        if (i === MAX_REVIEW_ENTRIES) break;
        if (STAMP_RE.test(entry.name)) stamps.push(entry.name);
      }
      return { kind: 'limit' };
    } finally {
      handle.closeSync();
    }
  } catch (_) {
    return { kind: 'unreadable' };
  }
}

/**
 * Read one byte to prove readability without a size limit on the rest of the summary.
 * @param {string} file
 * @param {Buffer} byte
 * @returns {'absent' | 'empty' | 'nonempty' | 'other' | 'unreadable'}
 */
function reviewSummary(file, byte) {
  const standing = standingAt(file);
  if (standing === 'absent' || standing === 'unreadable') return standing;
  if (standing !== 'file') return 'other';
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (e) {
    return e?.code === 'ELOOP' ? 'other' : 'unreadable';
  }
  try {
    if (!fs.fstatSync(fd).isFile()) return 'other';
    return fs.readSync(fd, byte, 0, 1, null) === 1 ? 'nonempty' : 'empty';
  } catch (_) {
    return 'unreadable';
  } finally {
    try { fs.closeSync(fd); } catch (_) { /* the read already decided */ }
  }
}

/**
 * @param {string} dir
 * @param {ReviewMode} mode
 * @param {number} cutoffMs  the latest earliest-instant a stamp may have and still count
 * @param {string | undefined} requested
 * @returns {Outcome}
 */
function listReviewStamps(dir, mode, cutoffMs, requested) {
  const entries = readReviewStamps(dir);
  if (entries.kind === 'limit') return fail(EXIT_CODES.REFUSED, 'the reviews folder holds more than ' + MAX_REVIEW_ENTRIES + ' entries');
  if (entries.kind !== 'ok') return fail(EXIT_CODES.INTERNAL_ERROR, 'the reviews folder cannot be read');
  let count = 0;
  let newest = '';
  let newestResolved = false;
  let foundRequested = false;
  const byte = Buffer.alloc(1);
  for (const stamp of entries.stamps) {
    const folder = dir + '/' + stamp;
    const standing = standingAt(folder);
    if (standing === 'unreadable' || standing === 'absent') return fail(EXIT_CODES.INTERNAL_ERROR, 'a listed stamp cannot be checked');
    if (standing !== 'folder') return fail(EXIT_CODES.REFUSED, 'a stamp is not a real folder');
    const review = reviewSummary(folder + '/review-summary.md', byte);
    const resolution = reviewSummary(folder + '/resolution-summary.md', byte);
    if (review === 'other' || resolution === 'other') return fail(EXIT_CODES.REFUSED, 'a summary is not a regular file');
    if (review === 'unreadable' || resolution === 'unreadable') return fail(EXIT_CODES.INTERNAL_ERROR, 'a summary cannot be read');
    const resolved = resolution === 'empty' || resolution === 'nonempty';
    const earliest = earliestInstantOf(stamp);
    if (earliest === null || earliest > cutoffMs || !(mode === 'open' ? review === 'nonempty' : resolved)) continue;
    count++;
    if (stamp === requested) foundRequested = true;
    if (stamp > newest) {
      newest = stamp;
      newestResolved = resolved;
    }
  }
  if (requested !== undefined && !foundRequested) return fail(EXIT_CODES.REFUSED, 'the requested review has no complete summary');
  const selected = requested ?? (mode === 'open' && newestResolved ? '' : newest);
  return { code: EXIT_CODES.OK, line: `COUNT=${count} STAMPS=${entries.stamps.length} DIR=${selected ? dir + '/' + selected : 'none'}` };
}

/**
 * @param {Exec} exec
 * @param {() => Date} now
 * @param {string} cwd
 * @param {ReviewMode} mode
 * @param {string | undefined} stamp
 * @returns {Outcome}
 */
function listReviews(exec, now, cwd, mode, stamp) {
  if (stamp !== undefined && !STAMP_RE.test(stamp)) return fail(EXIT_CODES.REFUSED, 'the requested review stamp breaks its rule');
  const top = localGit(exec, cwd, ['rev-parse', '--show-toplevel']);
  if (top && !top.error && top.status === 128 && /^fatal: (?:not a git repository|this operation must be run in a work tree)/.test(String(top.stderr))) {
    return fail(EXIT_CODES.REFUSED, 'not inside a git worktree');
  }
  if (!top || top.error || top.status !== 0) return fail(EXIT_CODES.INTERNAL_ERROR, 'git did not answer for the checkout root');
  const root = gitLine(top.stdout);
  if (root === null) return fail(EXIT_CODES.INTERNAL_ERROR, 'git gave no usable checkout root');
  if (plainParts(root) === null) return fail(EXIT_CODES.REFUSED, 'the root path is not an absolute path of plain names');

  const branch = localGit(exec, cwd, ['-c', 'core.fsmonitor=false', 'branch', '--show-current']);
  if (!branch || branch.error || branch.status !== 0) return fail(EXIT_CODES.INTERNAL_ERROR, 'git did not answer for the branch');
  const current = gitLine(branch.stdout);
  if (current === null) return fail(EXIT_CODES.INTERNAL_ERROR, 'git gave no usable branch name');
  if (current === '') return fail(EXIT_CODES.REFUSED, 'HEAD is detached');
  const parts = claimParts('reviews', current.replaceAll('/', '-'));
  if (parts === null) return fail(EXIT_CODES.REFUSED, 'the reviews slug breaks its rule');

  const nowMs = now().getTime();
  if (!Number.isFinite(nowMs)) return fail(EXIT_CODES.INTERNAL_ERROR, 'the clock gave no usable date');
  if (stamp !== undefined) {
    const earliest = earliestInstantOf(stamp);
    if (earliest === null) return fail(EXIT_CODES.REFUSED, 'the requested review stamp is not a real date');
    if (earliest > nowMs) return fail(EXIT_CODES.REFUSED, 'the requested review stamp is in the future');
  }
  let dir = root;
  for (const part of parts) {
    dir += '/' + part;
    const standing = standingAt(dir);
    if (standing === 'absent') {
      if (stamp !== undefined) return fail(EXIT_CODES.REFUSED, 'the requested review folder is absent');
      return { code: EXIT_CODES.OK, line: 'COUNT=0 STAMPS=0 DIR=none' };
    }
    if (standing === 'unreadable') return fail(EXIT_CODES.INTERNAL_ERROR, 'a reviews path cannot be checked');
    if (standing !== 'folder') return fail(EXIT_CODES.REFUSED, 'a reviews path is not a real folder');
  }
  return listReviewStamps(dir, mode, nowMs + REVIEW_CLOCK_SKEW_MS, stamp);
}

/**
 * The bytes of a regular file at an absolute path of plain names, of at most MAX_HASH_BYTES,
 * or the failure outcome.
 *
 * @param {string} file
 * @returns {{ ok: true, bytes: Buffer } | { ok: false, outcome: { code: number, line: string } }}
 */
function readPlainFile(file) {
  const refuse = reason => ({ ok: /** @type {false} */ (false), outcome: fail(EXIT_CODES.REFUSED, reason) });
  if (plainParts(file) === null) return refuse('the path is not an absolute path of plain names');
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (_) {
    return refuse('the file cannot be read');
  }
  if (!stat.isFile()) return refuse('the path is not a regular file');
  if (stat.size > MAX_HASH_BYTES) return refuse('the file is over ' + MAX_HASH_BYTES + ' bytes');
  // The lstat above only names the reason. The read opens the file once, never through a link
  // and never waiting on a FIFO, and checks the opened file again, so a file changed after the
  // lstat is refused, not read.
  const read = projectConfig.readBoundedRegularFile(file, MAX_HASH_BYTES, false);
  if (read.kind !== 'ok') return refuse('the file cannot be read');
  return { ok: true, bytes: read.bytes };
}

/**
 * @param {string} file
 * @returns {{ code: number, line: string }}
 */
function hash(file) {
  const read = readPlainFile(file);
  if (!read.ok) return read.outcome;
  return { code: EXIT_CODES.OK, line: 'SHA256=' + crypto.createHash('sha256').update(read.bytes).digest('hex') };
}

/**
 * How a design file's text falls short of the Overview and the Size forecast rules, or null.
 * Both defects go on one line, so one correction can fix both.
 *
 * @param {string} text
 * @returns {string | null}
 */
function forecastDefect(text) {
  const { lines } = maskFences(text.split(/\r?\n/));
  const first = lines.find(l => l.startsWith('## '));
  const overview = first !== undefined && OVERVIEW_HEADING_RE.test(first) ? null : 'the first section is not "## Overview"';
  const sizeForecast = sizeForecastDefect(lines);
  const defects = [overview, sizeForecast].filter(d => d !== null);
  return defects.length > 0 ? defects.join('; ') : null;
}

/**
 * D-PLAN-FENCES: mask fence lines and their contents without changing their positions.
 * The forecast and evidence section lookup share this toggle.
 *
 * @param {readonly string[]} rows
 * @returns {{ lines: string[], unbalanced: boolean }}
 */
function maskFences(rows) {
  let fenced = false;
  const lines = rows.map(line => {
    const fence = FENCE_RE.test(line);
    if (fence) fenced = !fenced;
    return fence || fenced ? FENCED_LINE : line;
  });
  return { lines, unbalanced: fenced };
}

/**
 * The first way the Implementation Plan section falls short of the Size forecast rule, or null.
 *
 * @param {string[]} lines the file lines, each fenced line already replaced by FENCED_LINE
 * @returns {string | null}
 */
function sizeForecastDefect(lines) {
  const headings = lines.flatMap((l, i) => (IMPLEMENTATION_PLAN_HEADING_RE.test(l) ? [i] : []));
  if (headings.length !== 1) return 'the file has ' + headings.length + ' "## Implementation Plan" headings, expected 1';
  const start = headings[0] + 1;
  const next = lines.findIndex((l, i) => i >= start && l.startsWith('## '));
  const filled = lines.slice(start, next < 0 ? lines.length : next).filter(l => l.trim() !== '');
  const last = filled.length > 0 ? filled[filled.length - 1] : '';
  if (!last.trimStart().startsWith(FORECAST_PREFIX)) return 'the Implementation Plan section does not end with a Size forecast line';
  const match = FORECAST_RE.exec(last);
  if (match === null) return 'the Size forecast line does not fit its shape';
  for (let low = 1; low < match.length; low += 2) {
    if (Number(match[low]) > Number(match[low + 1])) return 'a Size forecast range has its low above its high';
  }
  return null;
}

/**
 * @param {string} file
 * @returns {{ code: number, line: string }}
 */
function forecast(file) {
  const read = readPlainFile(file);
  if (!read.ok) return read.outcome;
  const defect = forecastDefect(read.bytes.toString('utf8'));
  return defect === null ? { code: EXIT_CODES.OK, line: 'OK=' + file } : fail(EXIT_CODES.REFUSED, defect);
}

/** @param {ReportFamily} family @param {string} name @returns {ReportFormat} */
function reportFormatFor(family, name) {
  if (family === 'reviews') return name === REPORT_SUMMARIES.reviews ? REPORT_FORMATS['review-summary'] : REPORT_FORMATS.review;
  if (family === 'bug-analysis') {
    return name === REPORT_SUMMARIES['bug-analysis'] ? REPORT_FORMATS['bug-analysis-summary'] : REPORT_FORMATS['bug-analysis'];
  }
  return name === REPORT_SUMMARIES.research ? REPORT_FORMATS['research-summary'] : REPORT_FORMATS.research[name];
}

/** @param {string} open @param {string} line */
function reportFenceAfter(open, line) {
  const marker = FENCE_RE.exec(line);
  if (marker === null) return open;
  const info = line.slice(marker[0].length);
  if (open === '') return marker[1][0] === '`' && info.includes('`') ? '' : marker[1];
  return marker[1].startsWith(open) && /^[ \t]*$/.test(info) ? '' : open;
}

/**
 * Read one row without its line end. Remove at most one two-space frame.
 * @param {Buffer} bytes @param {number} pos @param {boolean} [framed]
 */
function reportRow(bytes, pos, framed = false) {
  const nl = bytes.indexOf(10, pos);
  const next = nl < 0 ? bytes.length : nl + 1;
  const stop = nl < 0 ? next : nl - Number(bytes[nl - 1] === 13);
  const indented = framed && bytes[pos] === 32 && bytes[pos + 1] === 32;
  const start = indented ? pos + 2 : pos;
  return { line: bytes.toString('utf8', start, stop), start, next, indented };
}

/** @param {Buffer} bytes */
function trimReportBlankLines(bytes) {
  let first = bytes.length;
  let last = 0;
  for (let pos = 0; pos < bytes.length;) {
    const row = reportRow(bytes, pos);
    if (!/^[ \t]*$/.test(row.line)) {
      first = Math.min(first, pos);
      last = row.next;
    }
    pos = row.next;
  }
  return bytes.subarray(first, last);
}

/** Remove only outer blank lines and one matching outer fence pair. @param {Buffer} bytes */
function reportText(bytes) {
  const text = trimReportBlankLines(bytes);
  const first = reportRow(text, 0);
  const indent = first.line.startsWith('  ') ? '  ' : '';
  const marker = reportFenceAfter('', first.line.slice(indent.length));
  if (marker === '') return text;
  // The platform can append its metadata after the agent's closing fence.
  let closing = -1;
  let trailer = 0;
  const prefix = indent + marker;
  for (let pos = first.next; pos < text.length;) {
    const row = reportRow(text, pos);
    if (row.line.startsWith(prefix) && reportFenceAfter(marker, row.line.slice(indent.length)) === '') {
      closing = pos;
      trailer = row.next;
    }
    pos = row.next;
  }
  if (closing < 0 || !knownReportTrailer(text.toString('utf8', trailer))) return text;
  return trimReportBlankLines(text.subarray(first.next, closing));
}

/** @param {Buffer} bytes @param {ReportFormat} format @param {boolean} [framed] */
function reportOpening(bytes, format, framed = false) {
  let pos = 0;
  let valid = true;
  /** @type {string | undefined} */
  let title;
  for (const expected of format.start) {
    const row = reportRow(bytes, pos, framed);
    pos = row.next;
    if (typeof expected === 'string') {
      if (row.line !== expected) valid = false;
    } else {
      const match = expected.exec(row.line);
      if (match === null) valid = false;
      else if (row.line.trimEnd() === '#') title = '';
      else title = match[1] ?? /^# (.*?) Research\b/iu.exec(row.line)?.[1];
    }
  }
  return { pos, valid, title };
}

/** @param {string} line */
function reportFormatStartingWith(line) {
  return REPORT_FORMAT_LIST.find(({ start: [expected] }) => typeof expected === 'string' ? line === expected : expected.test(line));
}

/** @param {Buffer} bytes */
function startsAnyReport(bytes) {
  return reportFormatStartingWith(reportRow(bytes, 0, true).line) !== undefined;
}

/** Omit only text before a single report opening. @param {Buffer} bytes */
function reportFromTitle(bytes) {
  const unchanged = { text: bytes, before: null };
  let first = '';
  for (let pos = 0; pos < bytes.length;) {
    const { line, next, indented } = reportRow(bytes, pos, true);
    const format = reportFormatStartingWith(line);
    if (format !== undefined) {
      if (pos === 0) return unchanged;
      const text = bytes.subarray(pos);
      let fence = '';
      for (let tail = reportOpening(text, format, indented).pos; tail < text.length;) {
        const row = reportRow(text, tail, indented);
        const startLine = !indented && row.line.startsWith('  ') ? row.line.slice(2) : row.line;
        if (fence === '' && reportFormatStartingWith(startLine) !== undefined) return unchanged;
        fence = reportFenceAfter(fence, row.line);
        tail = row.next;
      }
      return { text, before: first === '' ? null : { bytes: bytes.subarray(0, pos), first } };
    }
    const trimmed = line.trim();
    if (trimmed !== '') {
      if (first !== '' || REPORT_PREFIX_MARKER_RE.test(line) || reportFormatStartingWith(trimmed) !== undefined) return unchanged;
      first = line;
    }
    pos = next;
  }
  return unchanged;
}

/**
 * Find the last end line outside a fence. Copy framed bytes once without their two spaces.
 * Retain the original line ends and leave the trailer outside the frame rule.
 * @param {Buffer} bytes
 * @param {string} endLine
 */
function splitReport(bytes, endLine) {
  const framed = bytes[0] === 32 && bytes[1] === 32;
  const clean = framed ? Buffer.alloc(bytes.length) : bytes;
  let fence = '';
  let frameValid = true;
  let written = 0;
  let end = 0;
  let cleanEnd = 0;
  for (let pos = 0; pos < bytes.length;) {
    const { line, start, next, indented } = reportRow(bytes, pos, framed);
    if (framed) {
      if (!indented && line !== '' && line !== ' ') frameValid = false;
      bytes.copy(clean, written, start, next);
    }
    written += next - start;
    if (fence === '' && line === endLine) {
      end = next;
      cleanEnd = frameValid ? written : 0;
    }
    fence = reportFenceAfter(fence, line);
    pos = next;
  }
  if (cleanEnd === 0) return /** @type {const} */ ({ ok: false, missingEnd: end === 0 });
  return /** @type {const} */ ({ ok: true, body: clean.subarray(0, cleanEnd), end, framed });
}

/** @param {Buffer} bytes @param {ReportFormat} format @returns {'valid' | 'invalid' | 'format fault'} */
function reportState(bytes, format) {
  const opening = reportOpening(bytes, format);
  if (!opening.valid) return 'invalid';
  let ordered = true;
  let fence = '';
  let body = false;
  let anchors = 0;
  let confidence = Number(format.anchored && REPORT_CONFIDENCE_RE.test(reportRow(bytes, 0).line));
  for (let pos = opening.pos; pos < bytes.length;) {
    const { line, next } = reportRow(bytes, pos);
    pos = next;
    if (format.anchored && REPORT_CONFIDENCE_RE.test(line)) confidence++;
    if (line === format.end) {
      if (pos !== bytes.length || !body || fence !== '') return 'invalid';
      return ordered && anchors === confidence ? 'valid' : 'format fault';
    }
    if (line.trim() !== '') body = true;
    const anchor = format.anchored && fence === '' ? REPORT_ANCHOR_RE.exec(line) : null;
    if (anchor !== null && anchor[1] !== String(++anchors)) ordered = false;
    fence = reportFenceAfter(fence, line);
  }
  return 'invalid';
}

/**
 * The number of lines of each named file in `head`, by path, or null when git gives no answer.
 * One `git grep -c` with the empty pattern counts them all, a last line with no line end
 * included. It lists no empty file and no link. Paths are literal.
 *
 * @param {Exec} exec @param {string} root @param {string} head @param {string[]} files
 * @returns {Map<string, number> | null}
 */
function lineCounts(exec, root, head, files) {
  const counts = new Map();
  if (files.length === 0) return counts;
  const res = localGit(exec, root, [
    '--literal-pathspecs', '-c', 'core.fsmonitor=false', 'grep', '--no-color', '--no-recurse-submodules', '-a', '-c', '-z', '-e', '', head, '--', ...files,
  ], LINE_COUNT_MAX_BUFFER);
  if (!res || res.error || (res.status !== 0 && res.status !== 1)) return null;
  for (const [, file, count] of String(res.stdout ?? '').matchAll(/([^\0]+)\0([0-9]+)\n/g)) {
    if (file.startsWith(head + ':')) counts.set(file.slice(head.length + 1), Number(count));
  }
  return counts;
}

/**
 * Why each location is not a real place in `head`: null for a real one, else a reason.
 *
 * @param {Exec} exec @param {string} root @param {string} head @param {(string | null)[]} locations
 * @returns {(string | null)[]}
 */
function locationDefects(exec, root, head, locations) {
  const parsed = locations.map(location => {
    const match = location === null ? null : LOCATION_RE.exec(location);
    if (match === null) return null;
    const [, file, first, last = first] = match;
    // A path of this shape can not name a repository file, and git refuses the whole call for some of them.
    const plain = file.length <= MAX_PATH_CHARS && file.split('/').every(part => part !== '' && part !== '.' && part !== '..');
    return { file, first: Number(first), last: Number(last), plain };
  });
  const files = new Set(parsed.flatMap(entry => (entry?.plain ? [entry.file] : [])));
  const counts = lineCounts(exec, root, head, [...files]);
  return parsed.map(entry => {
    if (entry === null) return 'no file and line given';
    if (!entry.plain) return 'not a path from the repository root';
    if (counts === null) return 'git did not answer';
    const count = counts.get(entry.file);
    if (count === undefined) return 'the reviewed commit has no such file, or it is empty';
    if (entry.first > entry.last) return 'the line range is reversed';
    return entry.last <= count ? null : `the file has ${count} lines`;
  });
}

/** @param {Exec} exec @param {string} cwd @param {string} head @param {string[]} locations */
function locate(exec, cwd, head, locations) {
  if (locations.some(location => /[\x00-\x1f\x7f]/.test(location))) {
    return fail(EXIT_CODES.REFUSED, 'a location holds a control character');
  }
  const top = settings.gitToplevel((file, argv, opts) => exec(file, argv, {
    ...opts, env: trackedAreas.gitEnvWithoutRedirects(process.env),
  }), cwd);
  if (top.kind === 'unknown') return fail(EXIT_CODES.INTERNAL_ERROR, 'git did not answer');
  if (top.kind === 'none') return fail(EXIT_CODES.REFUSED, 'the working directory is not in a checkout');
  const defects = locationDefects(exec, top.root, head, locations);
  return {
    code: EXIT_CODES.OK,
    line: locations.map((location, i) => `${location}: ${defects[i] === null ? 'ok' : `needs a check (${defects[i]})`}`).join('\n'),
  };
}

/**
 * D-LOCATION-MARK: a finding with a false location stays in the report, with its severity,
 * because the fault can be real and only the location wrong. The mark tells each later reader
 * that nobody has seen the code there.
 *
 * @param {Exec} exec @param {string} root @param {string} head @param {Buffer} body
 */
function markLocations(exec, root, head, body) {
  /** @type {{ at: number, indent: string, location: string | null }[]} */
  const findings = [];
  let fence = '';
  for (let pos = 0; pos < body.length;) {
    const { line, next } = reportRow(body, pos);
    pos = next;
    if (fence === '' && REPORT_ANCHOR_RE.test(line)) {
      findings.push({ at: next, indent: line.startsWith('- ') ? '  ' : '- ', location: TITLE_LOCATION_RE.exec(line)?.[1] ?? null });
    }
    fence = reportFenceAfter(fence, line);
  }
  const defects = locationDefects(exec, root, head, findings.map(finding => finding.location));
  /** @type {Buffer[]} */
  const parts = [];
  let from = 0;
  let marks = 0;
  findings.forEach(({ at, indent }, i) => {
    if (defects[i] === null) return;
    parts.push(body.subarray(from, at), Buffer.from(`${indent}Needs a check: ${defects[i]}\n`));
    from = at;
    marks++;
  });
  if (marks === 0) return { body };
  return { body: Buffer.concat([...parts, body.subarray(from)]), note: `findings with a location that needs a check: ${marks}` };
}

/** @param {string} text */
function reportTitleKey(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/** @param {ReportFamily} family @param {string} name @param {string} title */
function reportTitleState(family, name, title) {
  const key = reportTitleKey(title);
  if (/[{}]/.test(title) || key === '') return { defect: 'the report title is a placeholder or empty' };
  if (key.includes(reportTitleKey(name))) return {};
  const other = REPORT_NAMES[family].find(candidate => reportTitleKey(candidate) === key);
  return other === undefined ? { note: 'the title does not name ' + name } : { other, defect: 'the title names another report: ' + other };
}

/** @param {string} text */
function knownReportTrailer(text) {
  let rest = text.trimStart();
  if (rest.startsWith('agentId: ')) {
    const nl = rest.indexOf('\n');
    rest = nl < 0 ? '' : rest.slice(nl + 1).trimStart();
  }
  if (rest === '') return true;
  const close = rest.indexOf('</usage>');
  return rest.startsWith('<usage>') && close >= 0 && rest.slice(close + '</usage>'.length).trim() === '';
}

/** @param {string} text @param {boolean} framed */
function reportTrailerState(text, framed) {
  if (knownReportTrailer(text)) return {};
  let first = '';
  let fence = '';
  let previous = '';
  let heading = '';
  let structure = '';
  for (let pos = 0; pos < text.length;) {
    const nl = text.indexOf('\n', pos);
    const end = nl < 0 ? text.length : nl - Number(text[nl - 1] === '\r');
    const line = text.slice(framed && text.startsWith('  ', pos) ? pos + 2 : pos, end);
    const filled = line.trim() !== '';
    if (first === '' && filled) first = line;
    if (reportFormatStartingWith(line.trim()) !== undefined) return { defect: 'another report start line follows the end line' };
    const code = fence !== '' || reportFenceAfter('', line) !== '';
    fence = reportFenceAfter(fence, line);
    if (heading === '' && !code && /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)) heading = line;
    if (heading === '' && !code && previous !== '' && /^ {0,3}(?:=+|-+)[ \t]*$/.test(line)) heading = previous;
    if (structure === '' && (code
      || /^[ \t]*(?:- )?(?:\*\*)?\[I[0-9]+\]/.test(line) || REPORT_CONFIDENCE_RE.test(line))) structure = line;
    previous = filled && !code ? line : '';
    pos = nl < 0 ? text.length : nl + 1;
  }
  return { cut: heading !== '' || structure !== '', note: reportOmissionNote(text, heading || structure || first, 'after the end line') };
}

/** @param {string} text @param {string} first @param {'before the start line' | 'after the end line'} where */
function reportOmissionNote(text, first, where) {
  const preview = Array.from(first.slice(0, 160)).slice(0, 80).join('').replace(/[^ -~]/gu, '?');
  let length = text.length;
  for (const ch of text) length -= ch.length - 1;
  return `${length} characters ${where} were left out: ${preview}`;
}

/**
 * Judge a source title before its format can hide a swap.
 * @param {Buffer} source @param {ReportFamily} family @param {string} name
 * @param {string | null} stage @param {string} final @param {string} cut @param {number} mode
 * @param {LocationMarker | null} mark
 */
function collectPublish(source, family, name, stage, final, cut, mode, mark) {
  const { text: bytes, before } = reportFromTitle(reportText(source));
  const format = reportFormatFor(family, name);
  const opening = reportOpening(bytes, format, bytes[0] === 32 && bytes[1] === 32);
  const title = opening.title === undefined ? {} : reportTitleState(family, name, opening.title);
  if (title.other !== undefined && stage === null) return 'no copy';
  if (title.defect !== undefined) return collectRefusal(name, 'check failed', title.defect);
  if (!opening.valid) return collectRefusal(name, 'no start line', 'the report start line or trust tier is invalid');
  const split = splitReport(bytes, format.end);
  if (!split.ok && split.missingEnd) return collectRefusal(name, 'no end line', 'the report end line is absent or inside a fence');
  const state = split.ok ? reportState(split.body, format) : 'invalid';
  if (!split.ok || state === 'invalid') {
    return collectRefusal(name, 'check failed', 'the report format is invalid');
  }
  const trailer = reportTrailerState(bytes.toString('utf8', split.end), split.framed);
  if (trailer.defect !== undefined) return collectRefusal(name, 'check failed', trailer.defect);
  const marked = mark !== null && format.anchored ? mark(split.body) : { body: split.body };
  if (trailer.cut) {
    try { publishCleanReport(null, cut, source, mode, true); }
    catch (_) { return collectRefusal(name, 'write failed', 'the cut file could not be saved'); }
    printKept(name, cut);
  }
  if (standingAt(final) !== 'absent' || (stage === null && standingAt(final + '.part') !== 'absent')) {
    return collectRefusal(name, 'check failed', 'the final or staging path has the wrong state');
  }
  try {
    publishCleanReport(stage, final, marked.body, mode);
  } catch (_) {
    return collectRefusal(name, 'write failed', 'the report could not get its final name');
  }
  const beforeNote = before === null ? undefined
    : reportOmissionNote(before.bytes.toString('utf8'), before.first, 'before the start line');
  for (const note of [title.note, beforeNote, trailer.note, marked.note]) {
    if (note !== undefined) process.stderr.write(`plan-files: NOTE ${name}: ${note}\n`);
  }
  if (state === 'format fault') {
    process.stderr.write(`plan-files: NOTE ${name}: check finding labels and the Confidence count\n`);
    return 'saved (format fault)';
  }
  return 'saved';
}

/**
 * Keep the source until the prepared file has its final name. Put the temp file
 * outside the run folder so it never enters the run's closed set.
 * @param {string | null} target
 * @param {string} final
 * @param {Buffer} bytes
 * @param {number} mode
 * @param {boolean} [exclusive]
 */
function publishCleanReport(target, final, bytes, mode, exclusive = false) {
  const tempDir = fs.mkdtempSync(path.join(path.dirname(path.dirname(final)), '.report-'));
  const temp = path.join(tempDir, 'body');
  try {
    fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
    fs.chmodSync(temp, mode);
    // Use an exclusive copy for cuts. Node cleans up an unfinished copy on error.
    if (exclusive) fs.copyFileSync(temp, final, fs.constants.COPYFILE_EXCL);
    else fs.renameSync(temp, final);
  } finally {
    try { fs.unlinkSync(temp); } catch (_) { /* a rename can consume the temp name */ }
    try { fs.rmdirSync(tempDir); } catch (_) { /* cleanup does not decide publication */ }
  }
  if (target !== null) {
    try { fs.unlinkSync(target); } catch (_) { /* the final file is complete */ }
  }
}

/**
 * @param {readonly string[]} argv  process.argv
 * @param {CopyContext & { exec?: (file: string, args: string[], opts: object) => unknown, now?: () => Date, cwd?: string }} [deps]  tests only
 * @returns {{ code: number, line: string }}
 */
function main(argv, deps) {
  try {
    const args = parseArgs(argv);
    const copies = () => deps ?? { machineDir: projectConfig.machineDevflowDir(), sessionId: process.env.CLAUDE_CODE_SESSION_ID };
    if (args.kind === 'store') return storeReportCopy(copies());
    const base = deps && typeof deps.exec === 'function' ? deps.exec : settings.defaultExec;
    // git runs with no devflow time limit, as resolve-root.cjs runs it; the Bash tool's own
    // timeout bounds the call. runGit's limit is removed here.
    const exec = (file, gitArgs, opts) => base(file, gitArgs, { ...opts, timeout: undefined });
    const now = deps && typeof deps.now === 'function' ? deps.now : () => new Date();
    const cwd = gitSpelling(deps && typeof deps.cwd === 'string' ? deps.cwd : process.cwd());
    switch (args.kind) {
      case 'claim': return claim(exec, now, cwd, args.family, args.slug, Object.hasOwn(SLUG_FAMILIES, args.family) ? copies() : {});
      case 'collect': return collectReports(exec, cwd, { ...args, target: gitSpelling(args.target) }, copies());
      case 'locate': return locate(exec, cwd, args.head, args.locations);
      case 'check': return check(exec, gitSpelling(args.target));
      case 'forecast': return forecast(gitSpelling(args.target));
      case 'hash': return hash(gitSpelling(args.target));
      case 'list': return listReviews(exec, now, cwd, args.mode, args.stamp);
      default: return fail(EXIT_CODES.USAGE, USAGE);
    }
  } catch (_) {
    return fail(EXIT_CODES.INTERNAL_ERROR, 'internal error');
  }
}

/**
 * Settle whatever main() returned into what the boundary may print: a success carries
 * a line that passes the grammar, and every other outcome prints nothing.
 *
 * @param {unknown} outcome
 * @param {string} [operation]
 * @returns {Outcome}
 */
function settleOutcome(outcome, operation) {
  if (outcome === null || typeof outcome !== 'object' || !('code' in outcome) || !('line' in outcome)
    || typeof outcome.line !== 'string' || typeof outcome.code !== 'number') {
    return { code: EXIT_CODES.INTERNAL_ERROR, line: '' };
  }
  const { code, line } = outcome;
  if (code === EXIT_CODES.OK) {
    let valid;
    if (operation === 'store') valid = line === '';
    else if (operation === 'collect') valid = isCollectAnswer(line);
    else if (operation === 'locate') valid = line.split('\n').every(answer => LOCATE_ANSWER_RE.test(answer));
    else valid = OUTPUT_RE.test(line);
    return valid ? { code, line } : { code: EXIT_CODES.INTERNAL_ERROR, line: '' };
  }
  return { code: code === EXIT_CODES.USAGE || code === EXIT_CODES.REFUSED ? code : EXIT_CODES.INTERNAL_ERROR, line: '' };
}

/**
 * Only a check refusal may name a report outside the closed set or share a name.
 * @param {string} line
 */
function isCollectAnswer(line) {
  const names = new Map();
  const answers = line.split('\n', MAX_COLLECT_PAIRS + 1);
  if (answers.length > MAX_COLLECT_PAIRS) return false;
  for (const answer of answers) {
    const separator = answer.indexOf(': ');
    if (separator < 0) return false;
    const name = answer.slice(0, separator);
    const result = answer.slice(separator + 2);
    if (!COLLECT_ANSWER_RE.test(result) || !(isReportId(name) || name === INVALID_NAME)) return false;
    const previous = names.get(name);
    if ((!COLLECT_NAMES.has(name) || previous !== undefined) && result !== REFUSED_NAME_ANSWER) return false;
    if (previous !== undefined && previous !== REFUSED_NAME_ANSWER) return false;
    names.set(name, result);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Top-level boundary — the ONLY stdout write and the ONLY exitCode assignment
// ---------------------------------------------------------------------------

if (require.main === module) {
  if (process.platform === 'win32') {
    try { require('./lib/program-path.cjs').useSystemProgramPath(process.platform, process.env); }
    catch { process.env.NoDefaultCurrentDirectoryInExePath = '1'; }
  }
  let outcome;
  try {
    outcome = main(process.argv);
  } catch (_) {
    process.stderr.write('plan-files: internal error — failing closed\n');
    outcome = { code: EXIT_CODES.INTERNAL_ERROR, line: '' };
  }
  const settled = settleOutcome(outcome, process.argv[2]);
  if (settled.line !== '') process.stdout.write(settled.line + '\n');
  process.exitCode = settled.code;
}

module.exports = Object.freeze({
  EXIT_CODES,
  OUTPUT_RE,
  FENCE_RE,
  REPORT_NAMES,
  REPORT_PREPARATORY_FILES,
  REPORT_FORMATS,
  maskFences,
  checkFolderChain,
  parseArgs,
  settleOutcome,
  main,
});
