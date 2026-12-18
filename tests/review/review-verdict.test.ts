import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const script = path.resolve(import.meta.dirname, '../../src/assets/scripts/review-verdict.cjs');
const usage = 'Usage: node review-verdict.cjs --critical <n> --high <n> --medium <n> --security-report yes|no\n';
const run = (args: readonly string[]) => spawnSync(process.execPath, [script, ...args], {
  encoding: 'utf8', timeout: 5_000,
});
const args = (critical: string, high: string, medium: string, report: string) =>
  ['--critical', critical, '--high', high, '--medium', medium, '--security-report', report];

describe('review-verdict.cjs', () => {
  it.each([
    ['1', '0', '0', 'yes', 'BLOCK MERGE'],
    ['0', '1', '0', 'yes', 'CHANGES REQUESTED'],
    ['0', '0', '0', 'no', 'CHANGES REQUESTED'],
    ['0', '0', '1', 'yes', 'APPROVED WITH COMMENTS'],
    ['0', '0', '0', 'yes', 'APPROVED'],
    ['999999', '1', '1', 'no', 'BLOCK MERGE'],
    ['0', '1', '1', 'no', 'CHANGES REQUESTED'],
    ['0', '0', '1', 'no', 'CHANGES REQUESTED'],
  ])('maps counts %s/%s/%s and security report %s to %s', (critical, high, medium, report, verdict) => {
    const result = run(args(critical, high, medium, report));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(`VERDICT=${verdict}\n`);
    expect(result.stderr).toBe('');
  });

  it('accepts flags in any order and accepts leading zeros', () => {
    const result = run(['--security-report', 'yes', '--medium', '000001', '--high', '00', '--critical', '0']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('VERDICT=APPROVED WITH COMMENTS\n');
  });

  it.each([
    ['missing flag', args('0', '0', '0', 'yes').slice(0, -2)],
    ['missing value', args('0', '0', '0', 'yes').slice(0, -1)],
    ['duplicate flag', ['--critical', '0', '--high', '0', '--critical', '0', '--security-report', 'yes']],
    ['unknown flag', ['--critical', '0', '--high', '0', '--low', '0', '--security-report', 'yes']],
    ['extra argument', [...args('0', '0', '0', 'yes'), '1']],
    ['negative count', args('-1', '0', '0', 'yes')],
    ['non-digit count', args('0', '1e2', '0', 'yes')],
    ['empty count', args('0', '0', '', 'yes')],
    ['count with a newline', args('0', '0', '1\n', 'yes')],
    ['count over six digits', args('0', '0', '1000000', 'yes')],
    ['invalid security report flag', args('0', '0', '0', 'maybe')],
  ])('prints only usage for %s', (_, argv) => {
    const result = run(argv);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(usage);
  });
});
