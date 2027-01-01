/**
 * Architecture move guard — the 13 Architecture Overview paragraphs live in
 * `docs/reference/architecture.md` word for word, and CLAUDE.md no longer
 * carries them.
 *
 * CLAUDE.md is loaded into every session, so the long descriptions moved to a
 * doc that no session loads up front, and CLAUDE.md keeps one binding line per
 * rule. The move must lose no text. Each paragraph is pinned by its bold lead,
 * its byte length and the SHA-256 of its full line as it stood in CLAUDE.md
 * before the move, so a reworded or truncated paragraph in architecture.md
 * fails. The CLAUDE.md side checks that no paragraph is left behind: neither
 * its bold lead at a line start nor its opening words.
 *
 * Non-vacuity: the paragraph table is checked for size, every digest must hit a
 * line of architecture.md, and a seeded one-word edit is shown to miss.
 *
 * The curation paragraphs of architecture.md and the curation section of hooks.md
 * are not pinned by digest. They change with the code, so a second block of checks
 * holds the rules that the two docs must state in the same words.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'fs';
import { createHash } from 'crypto';
import * as os from 'os';
import * as path from 'path';
import { readManifest } from '../../src/core/manifest.js';
import { readMachineFeature } from '../../src/core/feature-switch.js';
import { readGateManifest } from '../../src/core/gate-level.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

interface MovedParagraph {
  readonly lead: string;
  readonly bytes: number;
  readonly sha256: string;
}

/**
 * The 13 paragraphs, as CLAUDE.md held them before the move. A deliberate edit of a
 * paragraph, such as an agent rename, re-sets its length and digest in the same commit.
 */
const MOVED_PARAGRAPHS: readonly MovedParagraph[] = [
  { lead: 'LLM-vs-plumbing principle', bytes: 361, sha256: '05bc53ef8893acc64bf775523aa2b5aa68c498ee9f122ce80e0f16cf9e845c96' },
  { lead: 'Runtime data', bytes: 2243, sha256: '9af3b4dc9c3633e7eb0661d252f3ea8eb75df39b13a8147598681f2abfc3f76a' },
  // Moves from 890 to 1523 bytes: state the OKF bundle layout and the migration commit exception.
  { lead: 'Feature Knowledge Bases', bytes: 1523, sha256: 'a8ecb99271244db0d0af658f535d1f92368cc293ed901744a66cd6ff358d4fc2' },
  { lead: 'Rules', bytes: 319, sha256: 'd6826dc4b431132b12df032831419dd384630b6a9b62244122fcbf6bb15963e9' },
  { lead: 'Selection-scoped Skill Installation', bytes: 532, sha256: '6fb4e7f9edd3e3fadfa766384dfcedffaddb178beff86543823dfe0aa8aec9fb' },
  { lead: 'Compliance', bytes: 1678, sha256: 'a018b44dc934f6b7fad19152a393247ba6197799fc476f369b5408e517106284' },
  { lead: 'Claude Code Flags', bytes: 782, sha256: '7843e9825d330ea42971a6b3d61ceec28477d788ec60c792d42557005e8b38b7' },
  { lead: 'Model Strategy', bytes: 399, sha256: '85f640c152f3bda79bde5819ec28e8ca7a84a952f161dff406ef2a25a5bae118' },
  // Moves from 1420 to 1537 bytes: state the GitHub debt backlog rule for security and compliance rows.
  { lead: 'Review publication', bytes: 1537, sha256: '489959c00cd201e1df2de5b5368f0f84540995b70e72184b971919a3c836e8a0' },
  { lead: 'Evidence policy', bytes: 1419, sha256: 'e8f0f7b9d8cb829e070e2f2d8c83c88e1a8009c85f4687a342372f7117c63052' },
  // Moves from 938 to 665 bytes: concise provider, Setup and skill-closure rules.
  { lead: 'Tracker', bytes: 665, sha256: '896eacd17b6169452fd174d6bdc222011e949cfbaa2b9e8c2271834d06bdc9e5' },
  // Moves from 1390 to 1431 bytes: name the owners and state when Track makes no call.
  { lead: 'Tracker operations', bytes: 1431, sha256: '51b723bb5c98a930594f1c198ccc14d85875409c451fe8241f43dda4e3ff630b' },
  // Moves from 917 to 899 bytes: name Track and Setup in the server rule.
  { lead: 'Tracker lifecycle', bytes: 899, sha256: '2e639b85328fb60c8552f8f3ba722af7995e8dbe70a2a45cd1a4423bdd2ab9b1' },
];

/** Characters of a paragraph's opening that must not survive in CLAUDE.md. */
const OPENING_CHARS = 60;

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const ARCHITECTURE_LINES = readFileSync(path.join(ROOT, 'docs/reference/architecture.md'), 'utf8').split('\n');
const CLAUDE_MD = readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8');

function findParagraph(lines: readonly string[], lead: string): string | undefined {
  return lines.find(line => line.startsWith(`**${lead}**`));
}

describe('Architecture Overview paragraphs moved to docs/reference/architecture.md', () => {
  it('pins 13 paragraphs with distinct leads', () => {
    expect(MOVED_PARAGRAPHS).toHaveLength(13);
    expect(new Set(MOVED_PARAGRAPHS.map(p => p.lead)).size).toBe(13);
  });

  for (const paragraph of MOVED_PARAGRAPHS) {
    it(`carries "${paragraph.lead}" verbatim`, () => {
      const line = findParagraph(ARCHITECTURE_LINES, paragraph.lead);
      expect(line, `architecture.md has no paragraph led by **${paragraph.lead}**`).toBeDefined();
      expect(Buffer.byteLength(line ?? '', 'utf8')).toBe(paragraph.bytes);
      expect(sha256(line ?? '')).toBe(paragraph.sha256);
    });

    it(`leaves "${paragraph.lead}" out of CLAUDE.md`, () => {
      expect(findParagraph(CLAUDE_MD.split('\n'), paragraph.lead)).toBeUndefined();
      const line = findParagraph(ARCHITECTURE_LINES, paragraph.lead) ?? '';
      expect(line.length).toBeGreaterThan(OPENING_CHARS);
      expect(CLAUDE_MD).not.toContain(line.slice(0, OPENING_CHARS));
    });
  }

  it('the digest check is live (a one-word edit misses)', () => {
    const [first] = MOVED_PARAGRAPHS;
    const line = findParagraph(ARCHITECTURE_LINES, first.lead) ?? '';
    expect(sha256(line)).toBe(first.sha256);
    expect(sha256(line.replace(/\s\S+$/, ' changed'))).not.toBe(first.sha256);
    expect(findParagraph(['**Other**: text'], first.lead)).toBeUndefined();
  });
});

const HOOKS_LINES = readFileSync(path.join(ROOT, 'docs/reference/hooks.md'), 'utf8').split('\n');

/** A line of text with its runs of white space folded to one space. */
function flat(text: string | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ');
}

function lineStarting(lines: readonly string[], start: string): string {
  const line = lines.find(candidate => candidate.startsWith(start));
  expect(line, `no line starts with ${start}`).toBeDefined();
  return flat(line);
}

describe('the machine switches paragraph states the manifest rules', () => {
  const switchRule = lineStarting(ARCHITECTURE_LINES, '**Machine switches**');

  it('says which commands heal the manifest and which write nothing', () => {
    expect(switchRule).toContain('The first `devflow` command that loads the whole manifest (for example `devflow init` or `devflow flags --status`) heals a legacy `kb` key.');
    expect(switchRule).toContain('The `--status` commands of knowledge and gates write nothing.');
    expect(switchRule).not.toContain('The first read of an older manifest rewrites it once');
  });
});

describe('the changelog records the tracked data folders change', () => {
  const changelog = readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');

  it('says what the change does, once, with its issue link', () => {
    const entry = '- **devflow ignores curation and memory files that git tracks, and says so at session start** ([#626](https://github.com/dean0x/devflow/issues/626)).';
    expect(changelog.split(entry)).toHaveLength(2);
  });
});

describe('CLAUDE.md names the rules that architecture.md describes', () => {
  const switchRule = lineStarting(ARCHITECTURE_LINES, '**Machine switches**');
  const invariants = CLAUDE_MD.split('\n').filter(line => /^\d+\. /.test(line));

  it('numbers the invariants one to n with no gap', () => {
    expect(invariants.map(line => Number.parseInt(line, 10))).toEqual(invariants.map((_line, index) => index + 1));
    expect(invariants.length).toBeGreaterThanOrEqual(44);
  });

  it('uninstall keeps a data folder that git tracks or does not answer for, and architecture.md says so', () => {
    const trackedFolders = lineStarting(ARCHITECTURE_LINES, '**Tracked data folders**');
    expect(invariants[43]).toBe('44. When git tracks a curation or memory data folder, or does not answer, uninstall keeps it.');
    expect(trackedFolders).toContain('It keeps a data folder when git tracks a file in it, or when git does not answer.');
  });

  it('the tracked data folders paragraph follows the machine switches paragraph', () => {
    const leads = ARCHITECTURE_LINES.map(line => /^\*\*([^*]+)\*\*/.exec(line)?.[1]).filter(lead => lead !== undefined);
    expect(leads.indexOf('Machine switches')).toBeGreaterThanOrEqual(0);
    expect(leads.indexOf('Tracked data folders')).toBe(leads.indexOf('Machine switches') + 1);
  });

  it('the old entry files are reported and only a confirmed uninstall deletes them', () => {
    expect(invariants[1]).toContain('Only a confirmed uninstall deletes them.');
    const oldData = lineStarting(ARCHITECTURE_LINES, '**Old project data**');
    expect(oldData).toContain('No devflow command moves or edits these files. Only a confirmed uninstall deletes them.');
  });

  it('the manifest carries the stored choices of devflow 3 as they are', () => {
    expect(invariants[42]).toBe('43. The manifest carries the stored `memory`, `curation`, `learning` and `decisions` choices as they are. A new install and `--reset` write `false` for the first three.');
    expect(switchRule).toContain('keeps the `memory`, `curation`, `learning` and `decisions` choices of devflow 3 as they are stored');
    expect(switchRule).toContain('write `false` for `memory`, `curation` and `learning`');
  });

  it('describes the build command by its output paths', () => {
    expect(CLAUDE_MD).toContain('`npm run build:mds` (every MDS host, to the `dist/` paths above)');
  });
});

describe('the manifest heal that the docs describe holds in code', () => {
  const unhealed = JSON.stringify({
    version: '3.7.0', plugins: [], scope: 'user', installedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    features: { ambient: true, memory: true, hud: false, kb: false, rules: true, flags: {}, proxy: false, learning: false },
  });

  it('the status readers of knowledge and gates leave an unhealed manifest as it is, and the full reader heals the kb key alone', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'devflow-heal-doc-'));
    const file = path.join(dir, 'manifest.json');
    try {
      writeFileSync(file, unhealed, 'utf8');
      await readMachineFeature(dir, 'knowledge');
      await readGateManifest(dir);
      expect(readFileSync(file, 'utf8')).toBe(unhealed);

      const manifest = await readManifest(dir);
      expect(manifest?.features.knowledge).toBe(false);
      const healed = (JSON.parse(readFileSync(file, 'utf8')) as { features: Record<string, unknown> }).features;
      expect(healed.knowledge).toBe(false);
      expect(healed).not.toHaveProperty('kb');
      expect(healed.learning).toBe(false);
      expect(healed).not.toHaveProperty('curation');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
