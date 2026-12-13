import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SUBPROCESS_TIMEOUT_MS } from '../evidence/seam.js';
import { ROOT } from '../helpers.js';

const script = join(ROOT, 'src/assets/scripts/release-trace.cjs');
const upper = '12345678-ABCD-4321-ABCD-123456789ABC';
const lower = upper.toLowerCase();

describe('release-trace shipped-check process', { timeout: 2 * SUBPROCESS_TIMEOUT_MS }, () => {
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
      cwd: dir, encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS,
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

  it.each([
    ['github', '- #1', 'PROJ-2'],
    ['jira', '- Refs PROJ-2', '#1'],
    ['jira', '- Refs PROJ-2', lower],
    ['linear', '- Refs A-3', 'other/repo#1'],
  ])('keeps the one-reference form under %s but refuses an extra reference: %s %s', (grammar, line, extra) => {
    const result = check(`${line}\n${line} ${extra}\n`, '--grammar', grammar);
    expect([result.status, result.stdout]).toEqual([0, `${line}\nSHIPPED kept:1 refused:1\n`]);
  });

  it.each([
    ['github', '- #13 see'],
    ['github', '- #13 www.attacker.example/x'],
    ['github', '- #1 '],
    ['jira', '- PROJ-1 jira.example/x'],
    ['jira', '- Refs PROJ-1 jira.example'],
    ['linear', '- Refs A-3 team/notes'],
    ['linear', `- Refs A-3 ${'A'.repeat(21)}`],
  ])('refuses text outside the %s bullet grammar: %j', (grammar, line) => {
    const result = check(line, '--grammar', grammar);
    expect([result.status, result.stdout, result.stderr]).toEqual([0, 'SHIPPED kept:0 refused:1\n', '']);
  });

  it('also requires a bare GitHub reference when no grammar is set', () => {
    const result = check('- Refs #13');
    expect([result.status, result.stdout]).toEqual([0, 'SHIPPED kept:0 refused:1\n']);
  });

  it('admits a file of exactly 16,384 bytes', () => {
    const input = '- #1\n'.repeat(3_276) + '- #2';
    expect(Buffer.byteLength(input)).toBe(16_384);
    const result = check(input, '--grammar', 'github');
    expect([result.status, result.stdout]).toEqual([0, input + '\nSHIPPED kept:3277 refused:0\n']);
  });

  it('admits a Jira bullet with 60 characters after the prefix and refuses one with 61', () => {
    const line = `- Refs PROJ-1 ${'A'.repeat(20)} ${'B'.repeat(20)} Linked`;
    expect(line.slice(2)).toHaveLength(60);
    const result = check(`${line}\n${line}s\n`, '--grammar', 'jira');
    expect([result.status, result.stdout]).toEqual([0, `${line}\nSHIPPED kept:1 refused:1\n`]);
  });

  it('refuses whole lines with disallowed characters, length, token count or truncation count', () => {
    const bad = ['- #1\r', '- #1\u2028', '- #1\0', '- #1 ' + 'A'.repeat(58), '- #1 PROJ-2', '- 123', '- & #1', '…and 0 more issues', '…and 1000000000 more issues', 'unexpected'];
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

  it.skipIf(process.platform === 'win32')('refuses a symlink before it reads the target', () => {
    const target = join(dir, 'target');
    writeFileSync(target, '- #1');
    symlinkSync(target, file);
    const result = spawnSync(process.execPath, [script, 'shipped-check', '--file', file], { encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS });
    expect([result.status, result.stdout]).toEqual([2, '']);
    expect(result.stderr).not.toContain(target);
  });

  it.skipIf(process.platform === 'win32').each([
    { label: 'mixed', data: '- #1\nnot a reference\n', output: '- #1\nSHIPPED kept:1 refused:1\nexit=0\n' },
    { label: 'over the file limit', data: 'a'.repeat(16_385), output: 'exit=2\n' },
  ])('the built D11 shell preserves the gate verdict and cleans both sets of files: $label', ({ data, output }) => {
    const agent = readFileSync(join(ROOT, 'dist/agents/git.md'), 'utf8');
    const reference = readFileSync(join(ROOT, 'dist/skills/git/references/pr/create-release.md'), 'utf8');
    const trap = agent.match(/`(trap '[^`]*' EXIT INT TERM)`/)?.[1];
    const chain = reference.match(/In the D11 shell run `([^`]+)`/)?.[1];
    if (!trap || !chain) throw new Error('Missing D11 trap or shipped section command');
    const scripts = join(dir, '.devflow', 'scripts');
    mkdirSync(scripts, { recursive: true });
    copyFileSync(script, join(scripts, 'release-trace.cjs'));
    const folder = mkdtempSync(join(dir, 'section-'));
    const section = join(folder, 'shipped');
    const raw = join(dir, 'notes');
    writeFileSync(section, data, { mode: 0o600 });
    writeFileSync(raw, '', { mode: 0o600 });
    const result = spawnSync('/bin/bash', ['-s'], {
      cwd: dir, encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS,
      env: { HOME: dir, PATH: `${join(process.execPath, '..')}:/usr/bin:/bin`, SECTION: section, DEVFLOW_NOTES_RAW: raw },
      input: `${trap}\n${chain.replace('{shipped file}', '$SECTION')}\n`,
    });
    expect([result.status, result.stdout]).toEqual([0, output]);
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(raw)).toBe(false);
  });

  it('refuses an unreadable file without echoing its path', () => {
    const result = spawnSync(process.execPath, [script, 'shipped-check', '--file', file], { encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS });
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
