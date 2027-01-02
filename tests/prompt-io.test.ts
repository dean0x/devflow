import { describe, it, expect } from 'vitest';
import * as promptIO from '../src/cli/commands/prompt-io.js';

describe('init questions', () => {
  it('wraps the box text, cost and current setting without loss', () => {
    const value = 'Framework with wide characters ' + '界'.repeat(48);
    const path = `/home/${'界'.repeat(48)}/.bashrc`;
    const box = promptIO.formatQuestionBox({
      text: `Private copies stay on this computer.\n${path}`,
      cost: 'Cost: one process per session.',
      current: value,
    });
    const lines = box.split('\n');
    expect(box).toContain('Cost: one process per session.');
    expect(box).toContain('Current setting: Framework with wide characters');
    expect(box.replaceAll('\n', '')).toContain(path);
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
