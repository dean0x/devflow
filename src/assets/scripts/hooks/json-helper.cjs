#!/usr/bin/env node

// src/assets/scripts/hooks/json-helper.cjs
// Provides jq-equivalent operations for hooks when jq is not installed, and the
// curation ops the Curate agent runs from the project root.
// SECURITY: This is a local CLI helper invoked only by shell hooks and the
// Curate agent with controlled arguments. No operation takes a file path: a
// file's content arrives on stdin (json-parse redirects it), and the curation ops
// build every path from the current directory.
// Usage: node json-helper.cjs <operation> [args...]
//
// Operations:
//   get-field <field> [default]           Read field from stdin JSON
//   get-string-field <field>              Read field from stdin JSON only when it is a string
//   array-length <field>                  Count of an array field in stdin JSON; `unknown` for any other type
//   extract-cwd-field <field>             Extract cwd + arbitrary field, SOH-byte delimited
//   extract-cwd-sid-field <field>         Extract cwd + typed session ID + field, SOH-byte delimited
//   session-output <context> [message]    Build SessionStart output envelope (+ systemMessage)
//   prompt-output <context>               Build UserPromptSubmit output envelope
//   backup-construct                      Build pre-compact backup JSON from --arg pairs
//   assign-anchor <decision|pitfall> <obs_id>
//                                          Promote a v2 observation to the next ADR/PF number,
//                                          skipping numbers tracked files cite; re-renders
//   retire-anchor <anchor> <Encoded|Superseded|Retired|Deprecated>
//                                          Make an entry inactive with the one JSON object on
//                                          stdin its status takes; re-renders
//   restore-anchor <anchor>               Make an inactive entry active again and due for
//                                          maintenance again, ordered after integrity problems and
//                                          legacy entries (among them if it is one); re-renders
//   refresh-anchor <anchor>... [--verified]
//                                          Re-project active v2 entries from the log, or stamp
//                                          them verified today; re-renders
//   rotate-observations                   Archive unreferenced observations idle 30+ days
//   put-observation --create|--update|--reinforce
//                                          Store one observation from one JSON object on
//                                          stdin; re-projects and re-renders its entries
//   list                                  Read-only: print the ledger and the log by section
//   show <anchor|obs_id>                  Read-only: print one entry as pretty JSON
//   claim-due                             Hand out the entries due for maintenance, leased
//                                          for a day, after the ref their claims are checked at
//   claim-queue                           Claim the curation queue for this run; prints
//                                          claimed <token>[ takeover] | busy | none
//   release-claim <token>                 Release the claim the token owns; prints
//                                          released | not-owner | gone
//   move-ledger <root>                    Move a project's old ledger folder to the new name,
//                                          once; prints none | busy | busy claim |
//                                          skipped tracked | skipped unknown | moved <mode>
//                                          and its backup, cause and notes
//   tracked-area <curation|memory|both> <root>
//                                          Does git track files in the data folders of the area
//                                          at the root? Prints tracked | untracked | unknown, and
//                                          for unknown a second line `cause <word>`
//
// Every curation op above except claim-queue, release-claim, move-ledger and tracked-area
// first refreshes the mtime of an existing queue claim — the heartbeat (D-OWNED-CLAIM).
// Where git tracks files in the curation data folders, or does not say whether it does,
// every curation op refuses with kind `tracked`, exit 1 and an empty stdout, and changes
// nothing; the answer is asked once per process.

'use strict';

const fs = require('fs');
const { constants: { MAX_STRING_LENGTH } } = require('buffer');

const op = process.argv[2];
const args = process.argv.slice(3);

/** The curation modules, once loaded; see curation(). */
let curationModules = null;

/**
 * The curation store, loaded on first use and memoized. The generic ops never
 * call it, so a hook that falls back from jq to node never pays for loading it,
 * and the store loads the renderer only when an op renders.
 *
 * @returns {{ store: object }}
 */
function curation() {
  if (curationModules === null) {
    curationModules = { store: require('./lib/curation-store.cjs') };
  }
  return curationModules;
}

/** The ledger move module, once loaded; see curationMove(). */
let curationMoveModule = null;

/**
 * The ledger move module, loaded on first use and memoized. Only the move op calls
 * it, so no other curation op loads the move code.
 *
 * @returns {object}
 */
function curationMove() {
  if (curationMoveModule === null) curationMoveModule = require('./lib/curation-move.cjs');
  return curationMoveModule;
}

/** The tracked-areas check, once loaded; see trackedAreas(). */
let trackedAreasModule = null;

/**
 * The tracked-areas check, loaded on first use and memoized. Only the tracked-area op
 * loads it from here: a leaf that requires node built-ins and the path helpers, never
 * the store.
 *
 * @returns {object}
 */
function trackedAreas() {
  if (trackedAreasModule === null) trackedAreasModule = require('./lib/tracked-areas.cjs');
  return trackedAreasModule;
}

/** The bytes each read of stdin asks for. */
const STDIN_READ_BYTES = 64 * 1024;

/** How long a read of stdin sleeps when a non-blocking descriptor has no input yet. */
const STDIN_WAIT_MS = 10;

/** The most sleeps one read of stdin takes: 10 s in all, long after any writer the helper's callers use has written. */
const STDIN_MAX_WAITS = 1000;

/** What Atomics.wait sleeps on: nothing notifies it, so each wait runs its full time. */
const STDIN_WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));

/**
 * Read stdin to its end, keeping at most `maxBytes`. Every op that reads stdin
 * reads it here, so the generic ops and the curation ops cannot read it two ways.
 * Never throws: a failure is a refusal.
 *
 * D-STDIN-FD0: stdin is read from file descriptor 0 itself, in reads repeated
 * until one returns no bytes — never by opening /dev/stdin, and never by the size
 * fstat reports. Reason: Linux opens /dev/stdin through /proc/self/fd/0, which
 * refuses a socket with ENXIO, and a node parent's 'pipe' hands its child a
 * socket; and for a pipe or a socket fstat reports only what is buffered so far,
 * 0 on Linux, not what the writer has still to send.
 *
 * A read of a non-blocking descriptor with no input yet fails with EAGAIN (Linux
 * and macOS give EWOULDBLOCK the same number, which node reports as EAGAIN). That
 * is not the end of the input: the reader sleeps STDIN_WAIT_MS and reads again,
 * at most STDIN_MAX_WAITS times in all. The loop is bounded: each pass takes at
 * least one byte, ends it, or spends one of those waits, and it stops once it
 * holds one byte more than `maxBytes`, so it never reads past that byte.
 *
 * @param {number} maxBytes
 * @returns {{ ok: true, value: string } | { ok: false, error: { kind: 'too-large' | 'unreadable', message: string } }}
 *   the text; or `too-large` when stdin holds more than `maxBytes`, `unreadable` when a read fails
 */
function readStdinUpTo(maxBytes) {
  const buf = Buffer.alloc(Math.min(STDIN_READ_BYTES, maxBytes + 1));
  const chunks = [];
  let total = 0;
  let waits = 0;
  while (total <= maxBytes) {
    let read;
    try {
      read = fs.readSync(0, buf, 0, Math.min(buf.length, maxBytes + 1 - total), null);
    } catch (err) {
      if (!err || err.code !== 'EAGAIN') {
        return { ok: false, error: { kind: 'unreadable', message: `stdin could not be read: ${err && err.message ? err.message : String(err)}` } };
      }
      if (waits === STDIN_MAX_WAITS) {
        return { ok: false, error: { kind: 'unreadable', message: `stdin could not be read: it had not ended after ${STDIN_MAX_WAITS * STDIN_WAIT_MS} ms of waiting for input` } };
      }
      waits += 1;
      Atomics.wait(STDIN_WAIT_CELL, 0, 0, STDIN_WAIT_MS);
      continue;
    }
    if (read === 0) break;
    chunks.push(Buffer.from(buf.subarray(0, read)));
    total += read;
  }
  if (total > maxBytes) return { ok: false, error: { kind: 'too-large', message: `stdin holds more than ${maxBytes} bytes` } };
  return { ok: true, value: Buffer.concat(chunks, total).toString('utf8') };
}

/**
 * The most stdin a generic op reads: the longest string node can build. A hook's
 * input, a Stop hook's last assistant message among it, has no limit of its own,
 * so a generic op refuses only what it could not hold as text.
 */
const STDIN_TEXT_MAX_BYTES = MAX_STRING_LENGTH;

/** A generic op's stdin, trimmed: '' when it cannot be read, so the op fails as it does on empty input. */
function readStdin() {
  const text = readStdinUpTo(STDIN_TEXT_MAX_BYTES);
  return text.ok ? text.value.trim() : '';
}

function getNestedField(obj, field) {
  const parts = field.split('.');
  let current = obj;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return undefined;
    current = current[part];
  }
  return current;
}

function parseArgs(argList) {
  const result = {};
  for (let i = 0; i < argList.length; i++) {
    if (argList[i] === '--arg' && i + 2 < argList.length) {
      result[argList[i + 1]] = argList[i + 2];
      i += 2;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Curation-op adapter
// ---------------------------------------------------------------------------

/**
 * Print a curation op's Result: `format(value)` and a newline on stdout, or the
 * error message and a newline on stderr. Returns the exit code for the op to set
 * as process.exitCode, so the process exits once, after the op has returned and
 * every lock it took is released. The error message keeps its line structure (a
 * refusal lists one problem per line), and each line has no control character, as it
 * may name a file the repository holds. At most REFUSAL_MAX_LINES lines print.
 *
 * @param {{ ok: true, value: unknown } | { ok: false, error: { message: string } }} result
 * @param {(value: any) => string} format - the stdout text for the value
 * @returns {0|1}
 */
function emit(result, format) {
  if (result.ok) {
    process.stdout.write(`${format(result.value)}\n`);
    return 0;
  }
  process.stderr.write(`${refusalText(result.error.message)}\n`);
  return 1;
}

/** The most lines of one refusal message that print. */
const REFUSAL_MAX_LINES = 200;

/**
 * A refusal message with each line scrubbed (singleLine) and the line structure kept.
 * Past REFUSAL_MAX_LINES lines, the rest become one `... N more lines` line.
 *
 * @param {string} message
 * @returns {string}
 */
function refusalText(message) {
  const { singleLine } = curation().store;
  const lines = String(message).split('\n');
  if (lines.length <= REFUSAL_MAX_LINES) return lines.map(line => singleLine(line)).join('\n');
  const shown = lines.slice(0, REFUSAL_MAX_LINES).map(line => singleLine(line));
  return [...shown, `... ${lines.length - REFUSAL_MAX_LINES} more lines`].join('\n');
}

/**
 * The first line of move-ledger's answer: the state, with `moved` followed by its mode,
 * `busy` followed by `claim` when a fresh queue claim holds the move, and `skipped`
 * followed by its reason (`tracked` or `unknown`).
 *
 * @param {{ state: string, mode?: string, reason?: string }} moved
 * @returns {string}
 */
function moveAnswerWord(moved) {
  if (moved.state === 'moved') return `moved ${moved.mode}`;
  if (moved.state === 'busy' && moved.reason === 'claim') return 'busy claim';
  if (moved.state === 'skipped') return `skipped ${moved.reason}`;
  return moved.state;
}

/**
 * Refuse a malformed command line: print `<op>: usage: <usage>` on stderr and exit 1,
 * before the op takes any lock.
 *
 * @param {string} usage - the usage text, starting with the op's name
 * @returns {never}
 */
function exitWithUsage(usage) {
  process.stderr.write(`${op}: usage: ${usage}\n`);
  process.exit(1);
}

/** The most stdin a curation op reads: far above any valid input, so a runaway writer is refused, not parsed. */
const STDIN_JSON_MAX_BYTES = 64 * 1024;

/**
 * A curation op's stdin as one JSON object: the one way text reaches a curation
 * op, so no field of it ever passes through argv or a shell word. Never throws.
 *
 * @param {string} opName - for the message
 * @returns {{ ok: true, value: object } | { ok: false, error: { kind: 'invalid-input', message: string } }}
 */
function readStdinJson(opName) {
  const refuse = message => ({ ok: false, error: { kind: 'invalid-input', message: `${opName}: ${message}` } });
  const text = readStdinUpTo(STDIN_JSON_MAX_BYTES);
  if (!text.ok) {
    return refuse(text.error.kind === 'too-large' ? `${text.error.message}; it must hold one JSON object` : text.error.message);
  }
  let value;
  try {
    value = JSON.parse(text.value);
  } catch {
    return refuse('stdin must hold one JSON object');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return refuse('stdin must hold one JSON object');
  return { ok: true, value };
}

/** put-observation's flags and the store modes they name. */
const PUT_MODES = new Map([['--create', 'create'], ['--update', 'update'], ['--reinforce', 'reinforce']]);

/** The entry types assign-anchor takes. */
const ENTRY_TYPES = new Set(['decision', 'pitfall']);

/**
 * The curation ops whose run sends the claim heartbeat first (D-OWNED-CLAIM).
 * claim-queue and release-claim manage the claim themselves, and the generic ops
 * never touch it. A new curation op joins this set.
 */
const CURATION_OPS = new Set([
  'assign-anchor', 'retire-anchor', 'restore-anchor', 'refresh-anchor', 'rotate-observations',
  'put-observation', 'list', 'show', 'claim-due',
]);

/** Send the claim heartbeat; a failure is reported on stderr and never stops the op. */
function heartbeat(root) {
  const beat = curation().store.touchClaim(root);
  if (!beat.ok) process.stderr.write(`${beat.error.message}\n`);
}

// The curation ops run from the project root and take no path to a curation file:
// each builds its paths from the current directory. Every op that writes takes the
// store's one curation lock through withDecisionsLock (D-ONE-LEARNING-LOCK) and
// refuses, creating nothing, when .devflow/curation/ is absent (D-NO-STRAY-TREE)
// or when it, or .devflow, is a symbolic link (D-NO-LINKED-TREE).
// A locked body returns its Result; emit prints it once the lock is released.
if (require.main === module) {
try {
  if (CURATION_OPS.has(op)) heartbeat(process.cwd());
  switch (op) {
    case 'get-field': {
      const input = JSON.parse(readStdin());
      const field = args[0];
      const def = args[1] || '';
      const val = getNestedField(input, field);
      console.log(val != null ? String(val) : def);
      break;
    }

    case 'get-string-field': {
      // The typed read: get-field stringifies, so the number 42 and the string
      // "42" are the same to it. Here a JSON string prints byte-exact (no
      // trailing newline added, so the caller sees the value's own) and every
      // other type, an absent field, or a string holding a NUL (no shell
      // variable can carry one) prints nothing.
      const input = JSON.parse(readStdin());
      const val = getNestedField(input, args[0]);
      if (typeof val === 'string' && !val.includes('\0')) process.stdout.write(val);
      break;
    }

    case 'array-length': {
      // The count of an array field: digits for an array, the word `unknown` for an
      // absent field or any other type, so a caller can tell none from not reported.
      // jq's `length` on an array agrees (json-parse json_array_length_file).
      const input = JSON.parse(readStdin());
      const val = getNestedField(input, args[0]);
      console.log(Array.isArray(val) ? String(val.length) : 'unknown');
      break;
    }

    case 'extract-cwd-field':
    case 'extract-cwd-sid-field': {
      const field = args[0];
      const input = JSON.parse(readStdin());
      const cwd = input.cwd || '';
      const value = (field && input[field]) || '';
      if (op === 'extract-cwd-field') {
        process.stdout.write(cwd + '\x01' + value);
        break;
      }
      // Cwd must fit before the first SOH. The value can contain SOH bytes.
      if (typeof cwd !== 'string' || cwd.includes('\0') || cwd.includes('\x01')) {
        process.exitCode = 1;
        break;
      }
      const id = input.session_id;
      const sid = typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : '';
      process.stdout.write(cwd + '\x01' + sid + '\x01' + value);
      break;
    }

    case 'session-output': {
      // D-SYSTEMMESSAGE-ENVELOPE (json-parse json_session_output): an optional second
      // argument is a user-facing message, carried in the top-level `systemMessage` key.
      // One argument, or an empty message, gives today's envelope; a message with an
      // empty context gives `systemMessage` alone, with no hookSpecificOutput key.
      const ctx = args[0];
      const message = args[1] || '';
      const envelope = {};
      if (message === '' || ctx !== '') {
        envelope.hookSpecificOutput = {
          hookEventName: 'SessionStart',
          additionalContext: ctx,
        };
      }
      if (message !== '') envelope.systemMessage = message;
      console.log(JSON.stringify(envelope));
      break;
    }

    case 'prompt-output': {
      const ctx = args[0];
      console.log(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext: ctx,
        },
      }));
      break;
    }

    case 'backup-construct': {
      const data = parseArgs(args);
      console.log(JSON.stringify({
        timestamp: data.ts || '',
        trigger: 'pre-compact',
        git: {
          branch: data.branch || '',
          status: data.status || '',
          log: data.log || '',
          diff_stat: data.diff || '',
        },
      }, null, 2));
      break;
    }

    // -------------------------------------------------------------------------
    // assign-anchor <decision|pitfall> <obs_id>
    // Promote a v2 observation no ledger row carries to the next entry of its
    // type, skipping each number a tracked file cites (assignAnchor,
    // curation-store.cjs: D-LEDGER-REGISTRY, D-E4-SKIP). It never writes the log.
    // stdout: the anchor; stderr: `assign-anchor: skipped <anchor>, cited in
    // <path>:<line>` for each number skipped. A cleanup warning does not undo the assignment.
    // -------------------------------------------------------------------------
    case 'assign-anchor': {
      const { store } = curation();
      if (args.length !== 2 || !ENTRY_TYPES.has(args[0]) || !store.OBS_ID_RE.test(args[1])) {
        exitWithUsage('assign-anchor <decision|pitfall> <obs_id> (run from the project root)');
      }
      const result = store.assignAnchor(process.cwd(), args[0], args[1]);
      if (result.ok) {
        for (const warning of result.value.cleanupWarnings ?? []) {
          process.stderr.write(`assign-anchor: number saved; ${store.singleLine(warning)}\n`);
        }
        for (const skip of result.value.skipped) {
          process.stderr.write(`assign-anchor: skipped ${skip.anchor_id}, cited in ${store.singleLine(skip.file)}:${skip.line}\n`);
        }
      }
      process.exitCode = emit(result, assigned => assigned.anchor_id);
      break;
    }

    // -------------------------------------------------------------------------
    // retire-anchor <anchor> <Encoded|Superseded|Retired|Deprecated>
    // Make an active entry inactive with the one JSON object on stdin its status
    // takes: { reason } for Retired and Deprecated, { by } for Superseded, and
    // { at, quote } for Encoded, the quote checked at the verify ref
    // (retireAnchor, curation-store.cjs: D-ENCODED-QUOTE).
    // stdout: the new status in lower case and the anchor, then `repointed
    // <anchor>` for each entry re-pointed to the successor
    // -------------------------------------------------------------------------
    case 'retire-anchor': {
      const { store } = curation();
      if (args.length !== 2 || !store.ANCHOR_ID_RE.test(args[0]) || !store.INACTIVE_STATUSES.includes(args[1])) {
        exitWithUsage('retire-anchor <anchor> <Encoded|Superseded|Retired|Deprecated> (one JSON object on stdin; run from the project root)');
      }
      const input = readStdinJson('retire-anchor');
      const result = input.ok ? store.retireAnchor(process.cwd(), args[0], args[1], input.value) : input;
      process.exitCode = emit(result, retired => [
        `${retired.status.toLowerCase()} ${retired.anchor_id}`,
        ...retired.repointed.map(anchorId => `repointed ${anchorId}`),
      ].join('\n'));
      break;
    }

    // -------------------------------------------------------------------------
    // restore-anchor <anchor>
    // Make an inactive entry active again, its notes, last_verified and
    // last_attempt cleared so it is due for maintenance again, ordered after
    // integrity problems and legacy entries, or among them when it is one
    // (restoreAnchor, curation-store.cjs: D-DUE-ORDER).
    // stdout: restored <anchor>
    // -------------------------------------------------------------------------
    case 'restore-anchor': {
      const { store } = curation();
      if (args.length !== 1 || !store.ANCHOR_ID_RE.test(args[0])) {
        exitWithUsage('restore-anchor <anchor> (run from the project root)');
      }
      process.exitCode = emit(store.restoreAnchor(process.cwd(), args[0]), restored => `restored ${restored.anchor_id}`);
      break;
    }

    // -------------------------------------------------------------------------
    // refresh-anchor <anchor> [<anchor>...] [--verified]
    // Re-project active v2 entries from their log rows, or under --verified stamp
    // them verified today; all or nothing (refreshAnchors, curation-store.cjs).
    // stdout: `reprojected <anchor>` or `unchanged <anchor>` per anchor, or
    // `verified <anchor>` under --verified, in the order given
    // -------------------------------------------------------------------------
    case 'refresh-anchor': {
      const { store } = curation();
      const verifiedFlags = args.filter(arg => arg === '--verified').length;
      const anchors = args.filter(arg => arg !== '--verified');
      if (verifiedFlags > 1 || anchors.length === 0 || !anchors.every(arg => store.ANCHOR_ID_RE.test(arg))) {
        exitWithUsage('refresh-anchor <anchor> [<anchor>...] [--verified] (run from the project root)');
      }
      const result = store.refreshAnchors(process.cwd(), anchors, { verified: verifiedFlags === 1 });
      process.exitCode = emit(result, ({ refreshed }) => refreshed.map(entry => `${entry.state} ${entry.anchor_id}`).join('\n'));
      break;
    }

    // -------------------------------------------------------------------------
    // rotate-observations
    // Archive the log rows no ledger row carries once 30 days have passed since
    // their last activity, and delete the usage telemetry's leftovers
    // (D-ROTATE-UNREFERENCED, curation-store.cjs). Takes no argument: the log and
    // the archive are the project root's.
    // stdout: rotated <N> observations
    // -------------------------------------------------------------------------
    case 'rotate-observations': {
      if (args.length > 0) exitWithUsage('rotate-observations (no arguments; run from the project root)');
      const result = curation().store.rotateObservations(process.cwd());
      process.exitCode = emit(result, ({ rotated }) => `rotated ${rotated} observations`);
      break;
    }

    // -------------------------------------------------------------------------
    // put-observation --create|--update|--reinforce
    // Store one observation from the JSON object on stdin (D-PUT-NOT-MERGE,
    // D-PUT-REPROJECTS, curation-store.cjs). Exactly one mode flag; no other argv.
    // stdout: created <id> | updated <id> | unchanged <id> | reinforced <id> <n>,
    // then one `reprojected <anchor>` line per entry re-projected
    // -------------------------------------------------------------------------
    case 'put-observation': {
      const mode = args.length === 1 ? PUT_MODES.get(args[0]) : undefined;
      if (mode === undefined) {
        exitWithUsage('put-observation --create|--update|--reinforce (one JSON object on stdin; run from the project root)');
      }
      const input = readStdinJson('put-observation');
      const result = input.ok ? curation().store.putObservation(process.cwd(), mode, input.value) : input;
      process.exitCode = emit(result, put => [
        put.outcome === 'reinforced' ? `reinforced ${put.id} ${put.observations}` : `${put.outcome} ${put.id}`,
        ...put.reprojected.map(anchorId => `reprojected ${anchorId}`),
      ].join('\n'));
      break;
    }

    // -------------------------------------------------------------------------
    // list
    // Print the ledger and the log by section, read-only (readListing and
    // formatListing, curation-store.cjs). Takes no argument.
    // stdout: the ACTIVE, INACTIVE, OBSERVATIONS and INTEGRITY sections, then
    // MALFORMED when lines were skipped
    // -------------------------------------------------------------------------
    case 'list': {
      if (args.length > 0) exitWithUsage('list (no arguments; run from the project root)');
      const { store } = curation();
      process.exitCode = emit(store.readListing(process.cwd()), store.formatListing);
      break;
    }

    // -------------------------------------------------------------------------
    // show <anchor|obs_id>
    // Print one entry, read-only (showByKey, curation-store.cjs).
    // stdout: pretty JSON { key, ledger, log, history_versions, flags }, plus
    // malformed when lines were skipped
    // -------------------------------------------------------------------------
    case 'show': {
      const { store } = curation();
      if (args.length !== 1 || !(store.ANCHOR_ID_RE.test(args[0]) || store.OBS_ID_RE.test(args[0]))) {
        exitWithUsage('show <anchor|obs_id> (run from the project root)');
      }
      process.exitCode = emit(store.showByKey(process.cwd(), args[0]), shown => JSON.stringify(shown, null, 2));
      break;
    }

    // -------------------------------------------------------------------------
    // claim-due
    // Hand out the entries due for maintenance and lease each for a day
    // (claimDue, curation-store.cjs: D-DUE-ORDER, D-VERIFY-REF). Takes no argument.
    // stdout: ref <origin/HEAD|HEAD> <sha12>, or ref none; then one
    // `<anchor> <reason> <bytes>` line per entry handed out, or due none
    // -------------------------------------------------------------------------
    case 'claim-due': {
      if (args.length > 0) exitWithUsage('claim-due (no arguments; run from the project root)');
      const { store } = curation();
      process.exitCode = emit(store.claimDue(process.cwd()), ({ ref, due }) => [
        ref === null ? 'ref none' : `ref ${ref.ref} ${ref.commit.slice(0, 12)}`,
        ...(due.length > 0 ? due.map(entry => `${store.singleLine(entry.anchor_id)} ${entry.reason} ${entry.bytes}`) : ['due none']),
      ].join('\n'));
      break;
    }

    // -------------------------------------------------------------------------
    // claim-queue
    // Claim the curation queue for this run (D-OWNED-CLAIM, curation-store.cjs).
    // Takes no argument; mints the token itself.
    // stdout: claimed <token> | claimed <token> takeover | busy | none
    // -------------------------------------------------------------------------
    case 'claim-queue': {
      if (args.length > 0) exitWithUsage('claim-queue (no arguments; run from the project root)');
      const result = curation().store.claimQueue(process.cwd());
      process.exitCode = emit(result, claim => (claim.state === 'claimed'
        ? `claimed ${claim.token}${claim.takeover ? ' takeover' : ''}`
        : claim.state));
      break;
    }

    // -------------------------------------------------------------------------
    // release-claim <token>
    // Release the claim the token owns (D-OWNED-CLAIM, curation-store.cjs).
    // stdout: released | not-owner | gone
    // -------------------------------------------------------------------------
    case 'release-claim': {
      const { store } = curation();
      if (args.length !== 1 || !store.CLAIM_TOKEN_RE.test(args[0])) {
        exitWithUsage('release-claim <token> (the 16 hex characters claim-queue printed)');
      }
      process.exitCode = emit(store.releaseClaim(process.cwd(), args[0]), release => release.state);
      break;
    }

    // -------------------------------------------------------------------------
    // move-ledger <root>
    // Move the project's old ledger folder to the new name, once (moveLedger,
    // curation-move.cjs). Not a curation op: it sends no heartbeat, because a
    // heartbeat would refresh a claim the move has to judge stale. Unlike the
    // curation ops it takes the root as an argument, so a caller outside the project
    // root can name it; the root stays one argv word, never a shell word. The two
    // folder names are the path helpers' own: no argument names them.
    // stdout: none | busy | busy claim | skipped tracked | skipped unknown | moved <mode>,
    // then `backup <name>` when a backup was made, `cause <word>` for `skipped unknown`
    // (one fixed word that says why git did not answer), and one `note <text>` line for
    // each note. `busy claim` means a fresh queue claim holds the move, which can last 15
    // minutes; plain `busy` means a lock does. `skipped tracked` means git tracks files in
    // a curation data folder, `skipped unknown` that git did not answer: nothing changed.
    // Every line is scrubbed here (singleLine):
    // a note may name a file the repository holds, and no line may carry a control
    // character or break into two.
    // -------------------------------------------------------------------------
    case 'move-ledger': {
      if (args.length !== 1) exitWithUsage('move-ledger <root> (the root is an absolute path)');
      const { store } = curation();
      process.exitCode = emit(curationMove().moveLedger(args[0]), moved => [
        moveAnswerWord(moved),
        ...(moved.state === 'moved' && moved.backup !== null ? [`backup ${moved.backup}`] : []),
        ...(moved.state === 'skipped' && moved.cause !== undefined ? [`cause ${moved.cause}`] : []),
        ...moved.notes.map(note => `note ${note}`),
      ].map(line => store.singleLine(line)).join('\n'));
      break;
    }

    // -------------------------------------------------------------------------
    // tracked-area <curation|memory|both> <root>
    // Does git track files in the data folders of the area at the root
    // (inspectTrackedAreaOnce, tracked-areas.cjs)? Not a curation op: it sends no
    // heartbeat and loads only the check. The root is an argument, so the shell gate
    // names the root it decided on; it stays one argv word, never a shell word. The
    // answer is asked once per root and area for the life of the process.
    // stdout: tracked | untracked | unknown, and for unknown a second line
    // `cause <word>` (one fixed word that says why git did not answer)
    // -------------------------------------------------------------------------
    case 'tracked-area': {
      const { AREA_PATHSPECS, inspectTrackedAreaOnce } = trackedAreas();
      if (args.length !== 2 || !Object.prototype.hasOwnProperty.call(AREA_PATHSPECS, args[0])) {
        exitWithUsage('tracked-area <curation|memory|both> <root> (the root is an absolute path)');
      }
      const { answer, cause } = inspectTrackedAreaOnce(args[1], args[0]);
      process.stdout.write(answer === 'unknown' ? `unknown\ncause ${cause}\n` : `${answer}\n`);
      break;
    }

    default:
      process.stderr.write(`json-helper: unknown operation "${op}"\n`);
      process.exit(1);
  }
} catch (err) {
  const reason = err && err.message ? err.message : String(err);
  process.stderr.write(`json-helper error: ${curationModules === null ? reason : curationModules.store.singleLine(reason)}\n`);
  process.exit(1);
}
} // end if (require.main === module)
