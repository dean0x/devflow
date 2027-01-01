import { describe, it, expect, vi } from 'vitest';
import { shouldRunComplianceStep } from '../src/cli/commands/compliance-prompts.js';
import * as promptIO from '../src/cli/commands/prompt-io.js';
import { shouldRunTrackerStep } from '../src/cli/commands/tracker-prompts.js';

type Input = Parameters<typeof promptIO.shouldRunPromptedWizardStep>[0];
type Row = [Input['mode'], Input['modePromptShown'], Input['isTTY'], Input['hasCliOverride'], boolean];

// Mode, Setup prompt shown, terminal, CLI override, expected result.
const rows: Row[] = [
  ['recommended', false, false, false, false],
  ['recommended', false, false, true, false],
  ['recommended', false, true, false, false],
  ['recommended', false, true, true, false],
  ['recommended', true, false, false, false],
  ['recommended', true, false, true, false],
  ['recommended', true, true, false, true],
  ['recommended', true, true, true, false],
  ['advanced', false, false, false, false],
  ['advanced', false, false, true, false],
  ['advanced', false, true, false, true],
  ['advanced', false, true, true, false],
  ['advanced', true, false, false, false],
  ['advanced', true, false, true, false],
  ['advanced', true, true, false, true],
  ['advanced', true, true, true, false],
];

describe('init questions', () => {
  it('wraps the box text, cost and current setting without loss', () => {
    const value = 'Framework with wide characters ' + '界'.repeat(48);
    const box = promptIO.formatQuestionBox({
      text: 'Private copies stay on this computer.',
      cost: 'Cost: one process per session.',
      current: value,
    });
    const lines = box.split('\n');
    expect(box).toContain('Cost: one process per session.');
    expect(box).toContain('Current setting: Framework with wide characters');
    expect(box.replaceAll('\n', '')).toContain('界'.repeat(48));
    expect(lines.every(line => line.replaceAll('界', 'xx').length + 6 <= 80)).toBe(true);
  });

  it.each([
    ['new', {}, 'all'],
    ['new', { recommended: true }, 'none'],
    ['new', { recommendedAnswer: true }, 'none'],
    ['new', { recommendedAnswer: false }, 'all'],
    ['saved', {}, 'new'],
    ['uninstall-copy', {}, 'new'],
    ['rejected', {}, 'all'],
    ['saved', { customize: true }, 'all'],
    ['saved', { plugin: true, customize: true }, 'none'],
    ['rejected', { plugin: true }, 'none'],
    ['rejected', { recommended: true }, 'none'],
    ['saved', { isTTY: false, customize: true }, 'none'],
  ] as const)('resolves question scope for %s with %j', (source, options, expected) => {
    expect(promptIO.resolveAsk({ isTTY: true, source, ...options })).toBe(expected);
  });

  it.each([
    ['all', false, false, true, true],
    ['new', true, false, true, true],
    ['new', false, false, true, false],
    ['none', true, false, true, false],
    ['all', true, true, true, false],
    ['new', true, false, false, false],
    ['all', true, true, false, false],
  ] as const)('asks with scope %s, new=%s, override=%s, available=%s: %s', (ask, isNew, hasCliOverride, canRunHere, expected) => {
    expect(promptIO.shouldAsk({ ask, isNew, hasCliOverride, canRunHere })).toBe(expected);
  });
});

describe('wizard step gates', () => {
  it('covers all 16 input combinations once', () => {
    expect(rows).toHaveLength(16);
    expect(new Set(rows.map(row => row.slice(0, 4).join(':'))).size).toBe(16);
  });

  it.each(rows)('mode=%s, prompt shown=%s, terminal=%s, override=%s → %s', (mode, modePromptShown, isTTY, hasCliOverride, expected) => {
    const input = { mode, modePromptShown, isTTY, hasCliOverride };
    expect({
      shared: promptIO.shouldRunPromptedWizardStep(input),
      compliance: shouldRunComplianceStep(input),
      tracker: shouldRunTrackerStep(input),
    }).toEqual({ shared: expected, compliance: expected, tracker: expected });
  });

  it('uses the shared decision for compliance and tracker', () => {
    const input: Input = { mode: 'advanced', modePromptShown: false, isTTY: true, hasCliOverride: false };
    const gate = vi.spyOn(promptIO, 'shouldRunPromptedWizardStep').mockReturnValue(false);
    try {
      expect({ compliance: shouldRunComplianceStep(input), tracker: shouldRunTrackerStep(input) })
        .toEqual({ compliance: false, tracker: false });
    } finally {
      gate.mockRestore();
    }
  });
});
