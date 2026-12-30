// tests/resolve/resolve-and-triage.test.ts
// The parts of /resolve and the Triage agent that a run depends on.
//
// Test groups:
//   1. resolve.md — the sections of the compiled output
//   2. triage.md — the security gate

import { describe, it, expect } from 'vitest';
import { loadFile, extractSection, resolveAgentSource } from '../helpers';

// ---------------------------------------------------------------------------
// Structural tests: resolve.md (base command)
// ---------------------------------------------------------------------------

describe('resolve.md — base command', () => {
  const content = loadFile('dist/commands/resolve.md');

  it('compiled resolve.md output artifact includes ## Verification section', () => {
    expect(content).toContain('## Verification');
  });

  it('compiled resolve.md output artifact includes ## By Design section', () => {
    expect(content).toContain('## By Design');
  });

  it('compiled resolve.md output artifact includes ## Fix Separately section', () => {
    expect(content).toContain('## Fix Separately');
  });

  it('compiled resolve.md output artifact includes ## Escalations section', () => {
    expect(content).toContain('## Escalations');
  });
});

// ---------------------------------------------------------------------------
// Structural tests: the Triage agent (resolveAgentSource)
// ---------------------------------------------------------------------------

describe('triage.md — disposition matrix', () => {
  const content = resolveAgentSource('triage').content;

  it('security gate rule is present and overrides other dispositions', () => {
    // Scope to the matrix section so wording drift elsewhere cannot satisfy this test.
    // Pins clause-0 identity, the "overrides all" declaration (first-match ordering), and
    // the specific outcome constraint — matching loose word co-occurrence is not enough.
    const matrixSection = extractSection(content, '## Blast-Radius Disposition Matrix', '## Risk Tier Definitions');
    expect(matrixSection).toMatch(/\*\*0\. SECURITY GATE \(overrides all\)/);
    expect(matrixSection).toContain('FIX_NOW or ESCALATED only');
  });
});
