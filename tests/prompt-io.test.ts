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
