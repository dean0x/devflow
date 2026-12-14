/**
 * Tests for src/core/agent-state.ts
 *
 * Pins the vocabulary shared by --list and the TUI so they cannot drift.
 */

import { describe, it, expect } from 'vitest';
import {
  classifyAgentState,
  AGENT_STATE_LABELS,
  formatEffortDisplay,
  type AgentState,
} from '../src/core/agent-state.js';

// ---------------------------------------------------------------------------
// AGENT_STATE_LABELS — vocabulary alignment
// ---------------------------------------------------------------------------

describe('AGENT_STATE_LABELS', () => {
  it('covers all four AgentState values', () => {
    const states: AgentState[] = ['active', 'saved-inactive', 'not-installed', 'unknown'];
    for (const s of states) {
      expect(AGENT_STATE_LABELS[s]).toBeDefined();
      expect(typeof AGENT_STATE_LABELS[s]).toBe('string');
    }
  });

  it('saved-inactive label is "saved-inactive" (matches TUI render cell)', () => {
    expect(AGENT_STATE_LABELS['saved-inactive']).toBe('saved-inactive');
  });

  it('active label is "active"', () => {
    expect(AGENT_STATE_LABELS['active']).toBe('active');
  });

  it('not-installed label is "not installed"', () => {
    expect(AGENT_STATE_LABELS['not-installed']).toBe('not installed');
  });

  it('unknown label is "unknown"', () => {
    expect(AGENT_STATE_LABELS['unknown']).toBe('unknown');
  });

  it('worker label is "worker" (D-WORKER-AGENTS row state, never produced by classifyAgentState)', () => {
    const state: AgentState = 'worker';
    expect(AGENT_STATE_LABELS[state]).toBe('worker');
  });
});

// ---------------------------------------------------------------------------
// formatEffortDisplay — the EFFORT cell shared by --list and the TUI
// ---------------------------------------------------------------------------

describe('formatEffortDisplay', () => {
  it('shows a configured level as is', () => {
    expect(formatEffortDisplay('high', 'medium')).toBe('high');
    expect(formatEffortDisplay('high', undefined)).toBe('high');
  });

  it('shows inherit as is, whatever the shipped effort', () => {
    expect(formatEffortDisplay('inherit', 'medium')).toBe('inherit');
  });

  it('shows default (<shipped>) when unconfigured and the shipped source carries an effort', () => {
    expect(formatEffortDisplay('default', 'medium')).toBe('default (medium)');
    expect(formatEffortDisplay('default', 'high')).toBe('default (high)');
  });

  it('shows plain default when unconfigured and the shipped source carries none', () => {
    expect(formatEffortDisplay('default', undefined)).toBe('default');
  });
});

// ---------------------------------------------------------------------------
// classifyAgentState — options-object form
// ---------------------------------------------------------------------------

describe('classifyAgentState', () => {
  it.each(['mismatch', 'unproven'] as const)('does not show a %s saved pair as active', kind => {
    expect(classifyAgentState({ configured: 'opus', proxyEnabled: true, installed: true, inRegistry: true,
      providerUsable: () => true, pair: { kind } })).toBe('saved-inactive');
  });
  it('returns "unknown" when not in registry', () => {
    expect(classifyAgentState({ configured: 'sonnet', proxyEnabled: false, installed: true, inRegistry: false })).toBe('unknown');
  });

  it('returns "not-installed" when not installed but in registry', () => {
    expect(classifyAgentState({ configured: 'sonnet', proxyEnabled: false, installed: false, inRegistry: true })).toBe('not-installed');
  });

  it('uses provider usability only for saved external models', () => {
    const flags = { proxyEnabled: true, installed: true, inRegistry: true, providerUsable: () => false };
    expect(classifyAgentState({ ...flags, configured: 'cursor:composer' })).toBe('saved-inactive');
    expect(classifyAgentState({ ...flags, configured: 'sonnet' })).toBe('active');
  });

  it('returns "saved-inactive" for dormant GPT model with proxy off', () => {
    expect(classifyAgentState({ configured: 'gpt-5.5', proxyEnabled: false, installed: true, inRegistry: true })).toBe('saved-inactive');
  });

  it('returns "active" for claude model with proxy off', () => {
    expect(classifyAgentState({ configured: 'sonnet', proxyEnabled: false, installed: true, inRegistry: true })).toBe('active');
  });

  it('returns "active" for GPT model with proxy ON', () => {
    expect(classifyAgentState({ configured: 'gpt-5.5', proxyEnabled: true, installed: true, inRegistry: true })).toBe('active');
  });

  it('returns "active" for default model', () => {
    expect(classifyAgentState({ configured: 'default', proxyEnabled: false, installed: true, inRegistry: true })).toBe('active');
  });
});
