import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ROOT } from '../helpers.js';

const script = join(ROOT, 'src/assets/scripts/release-trace.cjs');
const upper = '12345678-ABCD-4321-ABCD-123456789ABC';
const lower = upper.toLowerCase();

describe('release-trace shipped-check process', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'devflow-shipped-'));
    file = join(dir, 'section.md');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function check(input: string, ...args: string[]) {
    writeFileSync(file, input);
    return spawnSync(process.execPath, [script, 'shipped-check', '--file', file, ...args], {
      cwd: dir, encoding: 'utf8', timeout: 5_000,
    });
  }

  it('admits each line form and counts a key shared by two rows only once', () => {
    const section = ['## Shipped Issues', '', '- #12', '- A-3', '- PROJ-12', `- ${upper}`, `- ${lower}`, '…and 12 more issues', ''].join('\n');
    const result = check(section);
    expect([result.status, result.stderr, result.stdout]).toEqual([0, '', section + 'SHIPPED kept:8 refused:0\n']);
  });

  it('tries only the named provider and retains the original text', () => {
    const github = check('- PROJ-1\n- #2\n', '--grammar', 'github');
    expect([github.status, github.stdout]).toEqual([0, '- #2\nSHIPPED kept:1 refused:1\n']);
    const linear = check(`- a-3\n- ${lower}\n- #2\n`, '--grammar', 'linear');
    expect([linear.status, linear.stdout]).toEqual([0, `- a-3\n- ${lower}\nSHIPPED kept:2 refused:1\n`]);
  });

  it('refuses whole lines with disallowed characters, length, token count or truncation count', () => {
    const bad = ['- #1\r', '- #1 ', '- #1\0', '- #1 ' + 'A'.repeat(58), '- #1 PROJ-2', '- 123', '- & #1', '…and 0 more issues', '…and 1000000000 more issues', 'unexpected'];
    const result = check(['## Shipped Issues', ...bad, '- #42', ''].join('\n'));
    expect([result.status, result.stdout, result.stderr]).toEqual([0, `## Shipped Issues\n- #42\nSHIPPED kept:2 refused:${bad.length}\n`, '']);
  });

  it('does not pass a second physical line through the preceding line check', () => {
    const result = check('- #1\nrefused text\n');
    expect([result.status, result.stdout]).toEqual([0, '- #1\nSHIPPED kept:1 refused:1\n']);
  });

  it('fails closed on an unknown grammar without echoing the supplied value', () => {
    const result = check('- #1', '--grammar', 'not-a-provider');
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain('not-a-provider');
  });

  it('refuses an unreadable file without echoing its path', () => {
    const result = spawnSync(process.execPath, [script, 'shipped-check', '--file', file], { encoding: 'utf8', timeout: 5_000 });
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain(file);
  });
});

it('rechecks the selected grammar and each line at the final stdout boundary', () => {
  const { settleOutcome } = createRequire(import.meta.url)(script) as {
    settleOutcome: (outcome: { code: number; stdout: string }, grammar: 'github') => { code: number; stdout: string };
  };
  const good = { code: 0, stdout: '- #1\nSHIPPED kept:1 refused:0\n' };
  expect(settleOutcome(good, 'github')).toEqual(good);
  for (const stdout of ['- PROJ-1\nSHIPPED kept:1 refused:0\n', '- #1\nSHIPPED kept:2 refused:0\n', '- #1\nSHIPPED kept:1 refused:0\nextra\n']) {
    expect(settleOutcome({ code: 0, stdout }, 'github')).toEqual({ code: 5, stdout: '' });
  }
});
