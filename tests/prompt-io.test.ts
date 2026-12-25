/**
 * Tests for the shared wizard predicate, the note and the spinner in src/cli/commands/prompt-io.ts.
 *
 * `shouldRunPromptedWizardStep` is the one gate table for a wizard step that runs on the
 * Advanced path and on a Recommended path the user chose in the Setup-mode prompt. It keys
 * on `modePromptShown`, never on the mode name, so `--recommended` and the non-TTY fallback
 * keep their promptless contract. The table below covers every row the compliance, tracker
 * and gate-level docs list, plus the one combination none of them lists (a CLI override on
 * the non-TTY fallback).
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import * as p from '@clack/prompts';
import { clackNote, clackSpinner, shouldRunPromptedWizardStep } from '../src/cli/commands/prompt-io.js';

describe('shouldRunPromptedWizardStep', () => {
  const rows: Array<{
    name: string;
    input: Parameters<typeof shouldRunPromptedWizardStep>[0];
    expected: boolean;
  }> = [
    {
      name: '--recommended flag (mode=recommended, modePromptShown=false, isTTY=true)',
      input: { mode: 'recommended', modePromptShown: false, isTTY: true, hasCliOverride: false },
      expected: false,
    },
    {
      name: '!isTTY fallback (mode=recommended, modePromptShown=false, isTTY=false)',
      input: { mode: 'recommended', modePromptShown: false, isTTY: false, hasCliOverride: false },
      expected: false,
    },
    {
      name: 'interactive mode-prompt → Recommended (modePromptShown=true)',
      input: { mode: 'recommended', modePromptShown: true, isTTY: true, hasCliOverride: false },
      expected: true,
    },
    {
      name: '--advanced flag / re-init banner path (mode=advanced, modePromptShown=false)',
      input: { mode: 'advanced', modePromptShown: false, isTTY: true, hasCliOverride: false },
      expected: true,
    },
    {
      name: 'interactive mode-prompt → Advanced (modePromptShown=true)',
      input: { mode: 'advanced', modePromptShown: true, isTTY: true, hasCliOverride: false },
      expected: true,
    },
    {
      name: 'a CLI override on the Recommended path',
      input: { mode: 'recommended', modePromptShown: true, isTTY: true, hasCliOverride: true },
      expected: false,
    },
    {
      name: 'a CLI override on the Advanced path',
      input: { mode: 'advanced', modePromptShown: false, isTTY: true, hasCliOverride: true },
      expected: false,
    },
    {
      name: 'a CLI override on the non-TTY fallback',
      input: { mode: 'recommended', modePromptShown: false, isTTY: false, hasCliOverride: true },
      expected: false,
    },
  ];

  it('has exactly 8 rows', () => {
    expect(rows).toHaveLength(8);
  });

  for (const row of rows) {
    it(`${row.name} → ${row.expected}`, () => {
      expect(shouldRunPromptedWizardStep(row.input)).toBe(row.expected);
    });
  }

  it('answers false on a non-TTY run for every mode and prompt state, without a CLI override', () => {
    for (const mode of ['recommended', 'advanced'] as const) {
      for (const modePromptShown of [false, true]) {
        expect(
          shouldRunPromptedWizardStep({ mode, modePromptShown, isTTY: false, hasCliOverride: false }),
        ).toBe(false);
      }
    }
  });
});

describe('the note and the spinner', () => {
  const stdoutColumns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');

  afterEach(() => {
    vi.restoreAllMocks();
    if (stdoutColumns) Object.defineProperty(process.stdout, 'columns', stdoutColumns);
    else Reflect.deleteProperty(process.stdout, 'columns');
  });

  /** The text that `run` writes to a stdout of the given width, with no color codes. */
  function printed(columns: number | undefined, run: () => void): string {
    Object.defineProperty(process.stdout, 'columns', { value: columns, configurable: true, writable: true });
    const chunks: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { chunks.push(String(chunk)); return true; });
    try {
      run();
    } finally {
      write.mockRestore();
    }
    return stripVTControlCharacters(chunks.join(''));
  }

  const longPath = `/a/${'folder/'.repeat(20)}file.md`;

  it.each([['no terminal', undefined], ['a terminal that reports no width', 0]])('keeps each note line whole with %s', (_name, columns) => {
    const width = longPath.length + 2;
    const row = (text: string): string => `│  ${text.padEnd(width)}│`;
    expect(printed(columns, () => clackNote(`short\n${longPath}`, 'Title'))).toBe([
      '│',
      `◇  Title ${'─'.repeat(width - 'Title'.length - 1)}╮`,
      row(''), row('short'), row(longPath), row(''),
      `├${'─'.repeat(width + 2)}╯`,
      '',
    ].join('\n'));
  });

  it('wraps a note at the width of the terminal and loses no word', () => {
    const words = Array.from({ length: 30 }, (_, i) => `word${i}`);
    const out = printed(40, () => clackNote(words.join(' '), 'Title'));
    for (const line of out.split('\n')) expect(line.length).toBeLessThanOrEqual(40);
    expect(out.match(/word\d+/g)).toEqual(words);
  });

  it('prints a note in its place between other lines', () => {
    const out = printed(undefined, () => {
      p.log.info('before');
      clackNote('first', 'One');
      clackNote('second', 'Two');
      p.log.info('after');
    });
    const at = ['before', 'first', 'second', 'after'].map(text => out.indexOf(text));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('prints each stop line, also when the spinner no longer runs', () => {
    const out = printed(undefined, () => {
      const spinner = clackSpinner();
      spinner.start('Work');
      spinner.stop('Files copied');
      spinner.message('More work');
      spinner.stop('Asks for the password...');
      spinner.stop('Complete');
    });
    expect(out).toBe('│\n◇  Files copied\n◇  Asks for the password\n◇  Complete\n');
  });

  it('prints the stop line after a signal stopped the spinner', () => {
    const out = printed(undefined, () => {
      const before = process.listeners('SIGINT');
      const spinner = clackSpinner();
      spinner.start('Work');
      const added = process.listeners('SIGINT').filter(listener => !before.includes(listener));
      expect(added).toHaveLength(1);
      added[0]('SIGINT');
      spinner.stop('Complete');
    });
    expect(out).toBe('│\n■  Canceled\n◇  Complete\n');
  });

  it('is the only way that the CLI prints a note or a spinner', async () => {
    const root = path.resolve(import.meta.dirname, '../src');
    const files = (await fs.readdir(root, { recursive: true })).filter(file => file.endsWith('.ts'));
    const direct: string[] = [];
    for (const file of files) {
      if (/\bp\.(?:note|spinner)\(/.test(await fs.readFile(path.join(root, file), 'utf8'))) direct.push(file);
    }
    expect(direct).toEqual([path.join('cli', 'commands', 'prompt-io.ts')]);
  });
});
