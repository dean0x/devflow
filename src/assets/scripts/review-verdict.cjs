#!/usr/bin/env node
// src/assets/scripts/review-verdict.cjs
//
// Apply the review Merge Rules to the Blocking counts and security report flag.
// Installs beside plan-files.cjs under ~/.devflow/scripts/. No file or network access.
//
// Usage: node review-verdict.cjs --critical <n> --high <n> --medium <n> --security-report yes|no
// Counts have one to six decimal digits. Each flag must occur once.
// Exit 0: stdout has one line, VERDICT=<value>, with a final newline.
// Exit 2: stdout is empty. Stderr has one usage line.

'use strict';

const USAGE = 'Usage: node review-verdict.cjs --critical <n> --high <n> --medium <n> --security-report yes|no';
const FLAGS = new Set(['--critical', '--high', '--medium', '--security-report']);
const COUNT = /^[0-9]{1,6}$/;

/** @typedef {{critical: number, high: number, medium: number, hasSecurityReport: boolean}} ReviewFacts */

/** @param {ReviewFacts} facts */
function reviewVerdict({ critical, high, medium, hasSecurityReport }) {
  if (critical > 0) return 'BLOCK MERGE';
  if (high > 0) return 'CHANGES REQUESTED';
  if (!hasSecurityReport) return 'CHANGES REQUESTED';
  if (medium > 0) return 'APPROVED WITH COMMENTS';
  return 'APPROVED';
}

/**
 * @param {readonly string[]} argv
 * @returns {{ok: false} | {ok: true, value: ReviewFacts}}
 */
function parseArgs(argv) {
  const size = FLAGS.size * 2;
  if (argv.length !== size) return { ok: false };

  /** @type {Map<string, string>} */
  const values = new Map();
  for (let i = 0; i < size; i += 2) {
    const flag = argv[i];
    if (!FLAGS.has(flag) || values.has(flag)) return { ok: false };
    values.set(flag, argv[i + 1]);
  }

  const critical = values.get('--critical') ?? '';
  const high = values.get('--high') ?? '';
  const medium = values.get('--medium') ?? '';
  const report = values.get('--security-report');
  if (!COUNT.test(critical) || !COUNT.test(high) || !COUNT.test(medium)) return { ok: false };
  if (report !== 'yes' && report !== 'no') return { ok: false };
  return {
    ok: true,
    value: { critical: Number(critical), high: Number(high), medium: Number(medium), hasSecurityReport: report === 'yes' },
  };
}

/** @param {readonly string[]} argv */
function main(argv) {
  const parsed = parseArgs(argv);
  if (!parsed.ok) return { code: 2, line: USAGE };
  return { code: 0, line: `VERDICT=${reviewVerdict(parsed.value)}` };
}

if (require.main === module) {
  const { code, line } = main(process.argv.slice(2));
  const output = code === 0 ? process.stdout : process.stderr;
  output.write(`${line}\n`);
  process.exitCode = code;
}

module.exports = { reviewVerdict };
