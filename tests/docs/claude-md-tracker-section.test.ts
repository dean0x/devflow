/**
 * Architecture docs guard — CLAUDE.md size, the Tracker block and the
 * skill-installation heading.
 *
 * CLAUDE.md is loaded into every session in this repository, so its length is a
 * recurring cost. The Architecture Overview descriptions live in
 * `docs/reference/architecture.md`, which no session loads up front; CLAUDE.md
 * keeps the binding invariant lines. Three properties are mechanized here
 * because all of them drift silently:
 *
 *   1. CLAUDE.md stays within a character cap.
 *   2. The Tracker block in architecture.md stays within a character cap. It is
 *      the paragraph run most likely to absorb every new tracker detail, and a
 *      paragraph that grows a sentence per change has no natural stopping point.
 *   3. The Tracker block names no INTERNAL identifier. `ADR-NNN`, `PF-NNN`,
 *      `DR-10`, `OD-15` and `§14.2` address entries in the curation ledger, in
 *      a design artifact or in a phase brief — none of which a reader of
 *      the doc has open. A citation that cannot be followed is decoration,
 *      and a mis-numbered one is worse than none.
 *
 * Plus the end-state naming check: skills install for the SELECTED plugins and
 * their declared `requires:`, so the heading is `Selection-scoped Skill
 * Installation`. The old `Universal Skill Installation` heading describes an
 * install shape that no longer exists.
 *
 * Both collectors are named and both are driven against seeded known-bad input,
 * so a guard that stops seeing its subject fails instead of passing vacuously.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import * as path from 'path';

const ROOT = path.resolve(import.meta.dirname, '../..');

/**
 * D-CLAUDE-MD-RULES-ONLY: CLAUDE.md holds only binding invariant lines (one per
 * rule) and a plain-path pointer. The descriptions behind those lines live in
 * docs/reference/architecture.md, moved verbatim. This ceiling holds the size.
 *
 * Max characters of CLAUDE.md. Measure the file with no headroom. Record
 * the old value, new value and reason when a planned rule change moves this cap.
 */
const CLAUDE_MD_MAX_CHARS = 13161;

/**
 * Max characters of the Tracker block in docs/reference/architecture.md (all its paragraphs plus the
 * blank lines between them). Measured at the pin well under this value; may be
 * LOWERED after a pass that cuts the text, never raised — a cap raised to fit
 * whatever the block grew into is not a cap.
 */
const TRACKER_BLOCK_MAX_CHARS = 3500;

/** How many paragraphs the block is expected to carry, at minimum. */
const TRACKER_BLOCK_MIN_PARAGRAPHS = 3;

/**
 * The Tracker block: every CONSECUTIVE bold-lead paragraph whose lead begins
 * with `Tracker`, starting at the first one.
 *
 * Addressed by its own lead rather than by line numbers, so inserting a
 * paragraph above it does not silently re-point the guard at something else.
 * The run ends at the first bold-lead paragraph that is not a Tracker one, at a
 * markdown heading, or at a fence.
 */
function collectTrackerBlock(markdown: string): string {
  const lines = markdown.split('\n');
  const start = lines.findIndex(line => /^\*\*Tracker\b/.test(line));
  if (start === -1) return '';
  const out: string[] = [];
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (i > start && (/^#/.test(line) || /^```/.test(line))) break;
    if (i > start && /^\*\*/.test(line) && !/^\*\*Tracker\b/.test(line)) break;
    out.push(line);
  }
  // Trim the trailing blank line the run picks up before the next paragraph.
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
  return out.join('\n');
}

/**
 * Internal identifiers: ledger anchors, design-review markers, open decisions
 * and section coordinates. Each addresses a document the reader of CLAUDE.md
 * does not have.
 */
function collectInternalIds(text: string): string[] {
  return text.match(/ADR-\d+|PF-\d+|DR-\d+|OD-\d+|§\d+/g) ?? [];
}

const CLAUDE_MD = readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8');
const ARCHITECTURE_MD = readFileSync(path.join(ROOT, 'docs/reference/architecture.md'), 'utf8');

describe('CLAUDE.md: size', () => {
  it(`is at most ${CLAUDE_MD_MAX_CHARS} characters`, () => {
    expect(CLAUDE_MD.length).toBeLessThanOrEqual(CLAUDE_MD_MAX_CHARS);
  });

  it('names the helper migration commit as the only exception in invariant 12', () => {
    const invariant = CLAUDE_MD.split('\n').find(line => line.startsWith('12. '));
    expect(invariant).toBe(
      "12. The Knowledge agent commits only `features/index.md` and `{slug}/KNOWLEDGE.md` (`commit --only`), plus the knowledge script's one OKF migration commit of its exact list. Never `git add -A`, push or force.",
    );
  });

  it('keeps the invariant list and points at the architecture doc by plain path', () => {
    expect(CLAUDE_MD).toContain('Invariants:');
    expect(CLAUDE_MD).toContain('`docs/reference/architecture.md`');
    expect(CLAUDE_MD).toContain('`docs/reference/lean-prompts.md`');
    expect(CLAUDE_MD).not.toMatch(/(^|\s)@docs\/reference\/architecture\.md/m);
  });
});

describe('architecture.md: the Tracker block', () => {
  it('is present and carries the end-state paragraph run', () => {
    const block = collectTrackerBlock(ARCHITECTURE_MD);
    expect(block.length).toBeGreaterThan(0);
    const paragraphs = block.split('\n').filter(line => /^\*\*Tracker\b/.test(line));
    expect(paragraphs.length).toBeGreaterThanOrEqual(TRACKER_BLOCK_MIN_PARAGRAPHS);
  });

  it(`is at most ${TRACKER_BLOCK_MAX_CHARS} characters`, () => {
    const block = collectTrackerBlock(ARCHITECTURE_MD);
    expect(block.length).toBeLessThanOrEqual(TRACKER_BLOCK_MAX_CHARS);
  });

  it('names no internal identifier', () => {
    expect(collectInternalIds(collectTrackerBlock(ARCHITECTURE_MD))).toEqual([]);
  });

  it('collectTrackerBlock and collectInternalIds are live (known-bad probes)', () => {
    const seeded = [
      '**Prior paragraph**: untouched.',
      '',
      '**Tracker**: first, citing ADR-026 and PF-012.',
      '',
      '**Tracker operations**: second, citing DR-10 and OD-15 and §14.2.',
      '',
      '**Tracker lifecycle**: third.',
      '',
      '**Next paragraph**: must not be collected.',
    ].join('\n');
    const block = collectTrackerBlock(seeded);
    expect(block).toContain('**Tracker lifecycle**');
    expect(block).not.toContain('Next paragraph');
    expect(block).not.toContain('Prior paragraph');
    expect(collectInternalIds(block)).toEqual(['ADR-026', 'PF-012', 'DR-10', 'OD-15', '§14']);
    expect(collectInternalIds('no identifiers here')).toEqual([]);
  });
});

describe('the docs on tracked data folders', () => {
  const HOOKS_MD = readFileSync(path.join(ROOT, 'docs/reference/hooks.md'), 'utf8');
  const CLI_MD = readFileSync(path.join(ROOT, 'docs/cli-reference.md'), 'utf8');
  const paragraphs: ReadonlyArray<readonly [string, string, string]> = [
    ['architecture.md', ARCHITECTURE_MD, '**Tracked data folders**'],
    ['hooks.md (memory)', HOOKS_MD, '**A paused memory folder.**'],
    ['hooks.md (curation)', HOOKS_MD, '**A paused curation folder.**'],
    ['cli-reference.md (curation)', CLI_MD, 'When git tracks a file in a curation data folder at the ledger root'],
    ['cli-reference.md (memory)', CLI_MD, 'The memory folder of a checkout'],
  ];

  for (const [label, text, start] of paragraphs) {
    it(`${label} carries its paragraph, with no internal identifier`, () => {
      const paragraph = text.split('\n').find(line => line.startsWith(start)) ?? '';
      expect(paragraph.length).toBeGreaterThan(0);
      expect(collectInternalIds(paragraph)).toEqual([]);
    });
  }

  it('the architecture paragraph is not part of the Tracker block', () => {
    expect(collectTrackerBlock(ARCHITECTURE_MD)).not.toContain('Tracked data folders');
  });
});

describe('architecture.md: skill installation is described as selection-scoped', () => {
  it('carries the Selection-scoped Skill Installation paragraph', () => {
    expect(ARCHITECTURE_MD).toContain('**Selection-scoped Skill Installation**');
  });

  it('does not describe skill installation as universal', () => {
    expect(CLAUDE_MD).not.toContain('Universal Skill Installation');
    expect(ARCHITECTURE_MD).not.toContain('Universal Skill Installation');
  });
});
