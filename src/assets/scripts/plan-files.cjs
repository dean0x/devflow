#!/usr/bin/env node
// src/assets/scripts/plan-files.cjs
//
// The checks a command makes before it writes under <root>/.devflow/docs: claim a run folder
// (/plan, /code-review, /bug-analysis, /research) or the design folder (/plan), check one
// report or design path before it is written, check the Overview and the Size forecast line of
// design file text (/plan), hash a plan file (/implement checks that it did not change), and
// list reviews for the current branch. The name comes from its first user, /plan. Installed as a top-level
// sibling of resolve-settings.cjs under ~/.devflow/scripts/, and it requires that file,
// lib/project-config.cjs and hooks/lib/tracked-areas.cjs: claim and check use gitToplevel
// from resolve-settings.cjs, which also supplies defaultExec. The bounded plan file
// read is lib/project-config.cjs's (readBoundedRegularFile), and the `.devflow` folder
// spellings and the git environment without redirects are tracked-areas.cjs's
// (DEVFLOW_SPELLINGS, gitEnvWithoutRedirects). The script holds no other judgment
// and writes nothing except the folders `claim` makes. No network.
//
// Usage: node plan-files.cjs claim
//        node plan-files.cjs claim reviews|bug-analysis <branch-slug>
//        node plan-files.cjs claim research <topic-slug>
//        node plan-files.cjs claim design
//        node plan-files.cjs check <path>
//        node plan-files.cjs forecast <file>
//        node plan-files.cjs hash <file>
//        node plan-files.cjs list reviews open|resolved
//        node plan-files.cjs list reviews open --stamp <stamp>
//
// stdout on success is exactly one line, ended by "\n":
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
// Fail closed: on any failure stdout stays empty, stderr holds one reason line and the exit
// code is not 0.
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
const projectConfig = require('./lib/project-config.cjs');
const settings = require('./resolve-settings.cjs');
const trackedAreas = require('./hooks/lib/tracked-areas.cjs');

const EXIT_CODES = Object.freeze({
  OK: 0,
  USAGE: 1,
  REFUSED: 2,
  INTERNAL_ERROR: 4,
});

const USAGE = 'usage: node plan-files.cjs claim [reviews|bug-analysis|research <slug> | design] | check <path> | forecast <file> | hash <file> | list reviews open|resolved | list reviews open --stamp <stamp>';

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
const OUTPUT_RE = /^(?:(?:RUN_DIR|DIR|OK)=\/[^\x00-\x1f\x7f]*|SHA256=[0-9a-f]{64}|COUNT=(0|[1-9][0-9]{0,3}) STAMPS=(0|[1-9][0-9]{0,3}) DIR=(none|\/[^\x00-\x1f\x7f]*))$/;

/** The heading of the first design file section, with or without its list number. */
const OVERVIEW_HEADING_RE = /^## (?:[0-9]{1,2}\. )?Overview[ \t]*$/;

/** The heading of the design file section that ends with the Size forecast line, with or without its list number. */
const IMPLEMENTATION_PLAN_HEADING_RE = /^## (?:[0-9]{1,2}\. )?Implementation Plan[ \t]*$/;

/** A line that opens or closes a code fence. */
const FENCE_RE = /^ {0,3}(?:```|~~~)/;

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

/**
 * @param {unknown} argv  process.argv
 * @returns {{ kind: 'claim', family: string, slug: string } | { kind: 'check' | 'forecast' | 'hash', target: string } | { kind: 'list', mode: ReviewMode, stamp?: string } | { kind: 'usage' }}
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
    return { kind: rest[0], target: rest[1] };
  }
  if (rest[0] === 'list' && rest[1] === 'reviews') {
    const mode = rest[2];
    if (rest.length === 3 && (mode === 'open' || mode === 'resolved')) return { kind: 'list', mode };
    if (rest.length === 5 && mode === 'open' && rest[3] === '--stamp') return { kind: 'list', mode, stamp: rest[4] };
  }
  return { kind: 'usage' };
}

/**
 * The parts of an absolute path made of plain names, or null: the path must start with `/`,
 * hold no character PATH_BAD_RE names, and have no empty, `.` or `..` part.
 *
 * @param {string} p
 * @returns {string[] | null}
 */
function plainParts(p) {
  if (typeof p !== 'string' || p.length < 2 || p.length > MAX_PATH_CHARS || p[0] !== '/') return null;
  if (PATH_BAD_RE.test(p)) return null;
  const parts = p.slice(1).split('/');
  if (parts.length > MAX_SEGMENTS) return null;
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
function localGit(exec, cwd, argv) {
  return exec('git', argv, {
    cwd,
    env: { ...trackedAreas.gitEnvWithoutRedirects(process.env), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: LISTING_MAX_BUFFER,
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
 * @returns {{ code: number, line: string }}
 */
function claim(exec, now, cwd, family, slug) {
  const parts = claimParts(family, slug);
  if (parts === null) return fail(EXIT_CODES.REFUSED, 'the ' + family + ' slug breaks its rule');
  const top = settings.gitToplevel(exec, cwd);
  if (top.kind === 'unknown') return fail(EXIT_CODES.INTERNAL_ERROR, 'git did not answer');
  const slugFamily = Object.prototype.hasOwnProperty.call(SLUG_FAMILIES, family);
  if (top.kind === 'none' && !slugFamily) return fail(EXIT_CODES.REFUSED, 'not inside a git repository');
  const root = top.kind === 'none' ? cwd : top.root;
  if (plainParts(root) === null) return fail(EXIT_CODES.REFUSED, 'the root path holds a character that plan paths refuse');
  const stamps = family === 'design' ? [] : stampsOf(now());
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
    try {
      fs.mkdirSync(dir + '/' + stamp);
      return { code: EXIT_CODES.OK, line: 'RUN_DIR=' + dir + '/' + stamp };
    } catch (_) {
      // a clash: the next stamp has seconds
    }
  }
  return fail(EXIT_CODES.INTERNAL_ERROR, 'the run folder could not be made');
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
    return checkBelowRoot(exec, target, '/' + parts.slice(0, last - 3).join('/'), DESIGN_PARTS, false);
  }
  if (last < 5) return fail(EXIT_CODES.REFUSED, 'the path is not below a checkout root');
  const stamp = parts[last - 1];
  if (!NAME_RE.test(parts[last])) return fail(EXIT_CODES.REFUSED, 'the file name is not <letters>-<number>.md');
  if (!STAMP_RE.test(stamp)) return fail(EXIT_CODES.REFUSED, 'the folder is not a run stamp');
  if (parts.slice(last - 4, last - 1).join('/') !== PLAN_PATHSPEC) {
    return fail(EXIT_CODES.REFUSED, 'the run folder is not under .devflow/docs/plan');
  }
  return checkBelowRoot(exec, target, '/' + parts.slice(0, last - 4).join('/'), [...PLAN_PARTS, stamp], true);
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
  let dir = root;
  for (const part of folders) {
    dir += '/' + part;
    const standing = standingAt(dir);
    if (standing === 'absent') return { ok: false, code: EXIT_CODES.REFUSED, reason: 'no run folder was claimed: nothing stands at ' + JSON.stringify(dir).slice(0, 300) };
    if (standing !== 'folder') return { ok: false, code: EXIT_CODES.REFUSED, reason: 'a link or a file stands at ' + JSON.stringify(dir).slice(0, 300) };
  }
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

/**
 * @param {readonly string[]} argv  process.argv
 * @param {{ exec?: (file: string, args: string[], opts: object) => unknown, now?: () => Date, cwd?: string }} [deps]  tests only
 * @returns {{ code: number, line: string }}
 */
function main(argv, deps) {
  try {
    const base = deps && typeof deps.exec === 'function' ? deps.exec : settings.defaultExec;
    // git runs with no devflow time limit, as resolve-root.cjs runs it; the Bash tool's own
    // timeout bounds the call. runGit's limit is removed here.
    const exec = (file, gitArgs, opts) => base(file, gitArgs, { ...opts, timeout: undefined });
    const now = deps && typeof deps.now === 'function' ? deps.now : () => new Date();
    const cwd = deps && typeof deps.cwd === 'string' ? deps.cwd : process.cwd();
    const args = parseArgs(argv);
    switch (args.kind) {
      case 'claim': return claim(exec, now, cwd, args.family, args.slug);
      case 'check': return check(exec, args.target);
      case 'forecast': return forecast(args.target);
      case 'hash': return hash(args.target);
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
 * @returns {{ code: number, line: string }}
 */
function settleOutcome(outcome) {
  const o = /** @type {any} */ (outcome);
  if (o === null || typeof o !== 'object' || typeof o.line !== 'string' || typeof o.code !== 'number') {
    return { code: EXIT_CODES.INTERNAL_ERROR, line: '' };
  }
  if (o.code === EXIT_CODES.OK) {
    return OUTPUT_RE.test(o.line) ? { code: o.code, line: o.line } : { code: EXIT_CODES.INTERNAL_ERROR, line: '' };
  }
  return { code: o.code === EXIT_CODES.USAGE || o.code === EXIT_CODES.REFUSED ? o.code : EXIT_CODES.INTERNAL_ERROR, line: '' };
}

// ---------------------------------------------------------------------------
// Top-level boundary — the ONLY stdout write and the ONLY exitCode assignment
// ---------------------------------------------------------------------------

if (require.main === module) {
  let outcome;
  try {
    outcome = main(process.argv);
  } catch (_) {
    process.stderr.write('plan-files: internal error — failing closed\n');
    outcome = { code: EXIT_CODES.INTERNAL_ERROR, line: '' };
  }
  const settled = settleOutcome(outcome);
  if (settled.line !== '') process.stdout.write(settled.line + '\n');
  process.exitCode = settled.code;
}

module.exports = Object.freeze({
  EXIT_CODES,
  OUTPUT_RE,
  FENCE_RE,
  maskFences,
  checkFolderChain,
  parseArgs,
  settleOutcome,
  main,
});
