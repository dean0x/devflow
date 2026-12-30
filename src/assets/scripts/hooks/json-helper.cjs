#!/usr/bin/env node

// src/assets/scripts/hooks/json-helper.cjs
// Provides jq-equivalent operations for hooks when jq is not installed.
// SECURITY: This is a local CLI helper invoked only by shell hooks with controlled
// arguments. No operation reads a file that an argument names: a file's content
// arrives on stdin (json-parse redirects it).
// Usage: node json-helper.cjs <operation> [args...]
//
// Operations:
//   get-field <field> [default]           Read field from stdin JSON
//   get-string-field <field>              Read field from stdin JSON only when it is a string
//   extract-cwd-field <field>             Extract cwd + arbitrary field, SOH-byte delimited
//   knowledge-enabled <project-root>      Print the effective session knowledge switch
//   session-output <context> [message]    Build SessionStart output envelope (+ systemMessage)

'use strict';

const fs = require('fs');
const { constants: { MAX_STRING_LENGTH } } = require('buffer');

const op = process.argv[2];
const args = process.argv.slice(3);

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
 * reads it here, so no two ops read it two ways. Never throws: a failure is a
 * refusal.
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


/**
 * Refuse a malformed command line: print `<op>: usage: <usage>` on stderr and exit 1.
 *
 * @param {string} usage - the usage text, starting with the op's name
 * @returns {never}
 */
function exitWithUsage(usage) {
  process.stderr.write(`${op}: usage: ${usage}\n`);
  process.exit(1);
}

if (require.main === module) {
try {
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

    case 'extract-cwd-field': {
      const field = args[0];
      const input = JSON.parse(readStdin());
      const cwd = input.cwd || '';
      if (typeof cwd !== 'string' || cwd.includes('\0') || cwd.includes('\x01')) {
        process.exitCode = 1;
        break;
      }
      const value = (field && input[field]) || '';
      process.stdout.write(cwd + '\x01' + value);
      break;
    }

    case 'knowledge-enabled': {
      if (args.length !== 1 || !args[0].startsWith('/')) exitWithUsage('knowledge-enabled <project-root>');
      const { sessionKnowledgeOn } = require('../resolve-settings.cjs');
      process.stdout.write(String(sessionKnowledgeOn(args[0])));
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

    default:
      process.stderr.write(`json-helper: unknown operation "${op}"\n`);
      process.exit(1);
  }
} catch (err) {
  const reason = err && err.message ? err.message : String(err);
  process.stderr.write(`json-helper error: ${reason}\n`);
  process.exit(1);
}
} // end if (require.main === module)
