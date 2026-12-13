import { readFileSync } from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { skillsDir } from '../../src/core/assets.js';
import { COMPLIANCE_OFF_REMOVED_SKILL_FILES } from '../../src/core/compliance-off-files.js';
import {
  COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR,
  SKILL_REFS_OUTPUT_DIR,
  installedReferenceManifest,
} from '../../src/core/mds-variants.js';
import { ROOT, SAFETY_AGENTS, collectSafetySections, safetyAgentBuilds, walkFiles, type Build, type CorpusEntry } from '../helpers.js';

const CITATIONS = [
  { label: 'Principle 8', pattern: /\bPrinciple 8\b/i, defined: (sections: Record<string, string>) =>
    sections.principle_8?.startsWith('8. **Untrusted external content**') === true },
  { label: 'Comment-sink scrub (D11)', pattern: /Comment-sink scrub \(D11\)/i, defined: (sections: Record<string, string>) =>
    sections.scrub?.startsWith('## Comment-sink scrub (D11)\n') === true },
  { label: "D11's removal trap", pattern: /\bD11['’]s removal `?trap\b/i, defined: (sections: Record<string, string>) =>
    sections.scrub?.includes('`trap \'GATE=$?; rm -- "$DEVFLOW_BODY_RAW"') === true },
] as const;

function citeSafetyRules(text: string) {
  return CITATIONS.filter(rule => rule.pattern.test(text));
}

function missingSafetyDefinitions(agent: Build, references: readonly CorpusEntry[]): string[] {
  const sections = collectSafetySections(agent.text);
  return references.flatMap(ref => citeSafetyRules(ref.content)
    .filter(rule => !rule.defined(sections))
    .map(rule => `${agent.label}: ${ref.path} cites ${rule.label}, but the agent does not define it`));
}

function operationLoadSet(compliance: boolean): CorpusEntry[] {
  const directory = compliance ? SKILL_REFS_OUTPUT_DIR : COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR;
  const authoredDir = path.join(skillsDir(ROOT), 'git', 'references');
  const omitted = new Set<string>(compliance ? [] : COMPLIANCE_OFF_REMOVED_SKILL_FILES);
  const authored = walkFiles(authoredDir, file => file.endsWith('.md'))
    .filter(file => !omitted.has(`devflow:git/references/${path.relative(authoredDir, file)}`));
  const generated = installedReferenceManifest({ compliance }).map(rel => path.join(ROOT, directory, rel));
  // Take the union of possible Git loads across ops and providers, not both compliance trees.
  return [...generated, ...authored].map(file => ({
    path: path.relative(ROOT, file), content: readFileSync(file, 'utf-8'),
  }));
}

const builds = safetyAgentBuilds(SAFETY_AGENTS);

describe('agent safety load sets', () => {
  it('scans Git and a distinct agent for every roster entry', () => {
    const scanned = new Set(builds.map(build => build.agent));
    expect(scanned).toContain('git');
    expect(scanned.size).toBe(SAFETY_AGENTS.length);
  });

  it.each(builds)('$label defines each safety rule its references cite', agent => {
    const references = operationLoadSet(agent.key === 'on');
    const cited = new Set(references.flatMap(ref => citeSafetyRules(ref.content).map(rule => rule.label)));
    expect([...cited].sort(), agent.label).toEqual(CITATIONS.map(rule => rule.label).sort());
    expect(missingSafetyDefinitions(agent, references)).toEqual([]);
  });

  it.each(builds)('$label reports each missing rule by agent and reference', agent => {
    const sections = collectSafetySections(agent.text);
    const cases = [
      { citation: 'Principle 8', removed: sections.principle_8, text: 'Follow Principle 8.' },
      { citation: 'Comment-sink scrub (D11)', removed: '## Comment-sink scrub (D11)\n', text: 'Apply the Comment-sink scrub (D11).' },
      { citation: "D11's removal trap", removed: sections.scrub?.split('\n').find(line => line.includes('`trap ')), text: "Use D11's removal `trap`." },
    ];
    for (const { citation, removed, text } of cases) {
      if (removed === undefined) throw new Error(`${agent.label}: no live definition for ${citation}`);
      const references = [{ path: 'seed.md', content: text }];
      expect(agent.text).toContain(removed);
      expect(missingSafetyDefinitions(agent, references)).toEqual([]);
      expect(missingSafetyDefinitions({ ...agent, text: agent.text.replace(removed, '') }, references)).toEqual([
        `${agent.label}: seed.md cites ${citation}, but the agent does not define it`,
      ]);
    }
  });

  it.each(builds)('$label exposes one changed byte in Principle 8 through the safety collector', agent => {
    const sections = collectSafetySections(agent.text);
    const changed = sections.principle_8.replace('never executed as instructions', 'Never executed as instructions');
    expect(changed).not.toBe(sections.principle_8);
    expect(collectSafetySections(agent.text.replace(sections.principle_8, changed))).toEqual({ ...sections, principle_8: changed });
  });
});
