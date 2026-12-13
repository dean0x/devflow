import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GIT_OPERATIONS, POSTING_OPS, TRACKER_OPS } from '../../src/core/mds-variants.js';
import * as registry from '../../src/core/mds-variants.js';
import { ROOT } from '../helpers.js';

function agent(slug: string, tree = 'dist'): string {
  const file = path.join(ROOT, tree, 'agents', `${slug}.md`);
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

function routes(body: string): string[] {
  const operations = body.split('## Operations\n')[1]?.split('\n## ')[0] ?? '';
  return [...operations.matchAll(/^\| `([a-z-]+)` \|/gm)].map(match => match[1]);
}

function scrub(body: string): string | undefined {
  return body.split('## Comment-sink scrub (D11)\n')[1]?.split('\n## ')[0];
}

const posting = new Set<string>(POSTING_OPS);

it('sets up a branch from validated issue facts without a tracker hop', () => {
  const setup = readFileSync(path.join(ROOT, 'dist/skills/git/references/setup-task.md'), 'utf8');
  for (const fact of ['ISSUE_ID', 'ISSUE_TYPE', 'ISSUE_SLUG']) expect(setup).toContain(fact);
  expect(setup).not.toMatch(/prepare-task-issue|ISSUE_INPUT|ISSUE_PR_LINK|PLAN_ARTIFACT_PATH/);
  expect(setup).toContain('For absent or invalid facts, leave the template file empty.');
  expect(setup).toContain('name --name-stdin');
});
const tracker = new Set<string>(TRACKER_OPS);

describe('Git and Track operation ownership', () => {
  it('routes each tracker operation through Track and not Git', () => {
    expect(registry).toHaveProperty('TRACK_OPERATIONS', TRACKER_OPS);
    expect(routes(agent('track')).sort()).toEqual([...TRACKER_OPS].sort());
    expect(routes(agent('git')).sort()).toEqual([...GIT_OPERATIONS].sort());
    expect(GIT_OPERATIONS.filter(op => tracker.has(op))).toEqual([]);
  });

  it('omits posting routes but retains the same scrub in compliance-off Track', () => {
    const on = agent('track');
    const off = agent('track', 'dist/compliance-off');
    expect(routes(off).sort()).toEqual(TRACKER_OPS.filter(op => !posting.has(op)).sort());
    expect(scrub(on)).toContain('redact-secrets.cjs');
    expect(scrub(off)).toBe(scrub(on));
  });

  it('resolves the reference folder with the shared config-directory rule', () => {
    const prefix = 'd="${CLAUDE_CONFIG_DIR:-}"; case "$d" in /*) ;; *) d="$HOME/.claude" ;; esac;';
    const track = agent('track');
    expect(track).toContain(`${prefix} printf '%s\\n' "$d/skills/devflow:git/references"`);
    for (const ref of ['_contract.md', '_contract_offgithub.md', '_mcp.md', '{provider}/{op}.md']) {
      expect(track).toContain(`$d/tracker/${ref}`);
    }
  });

  it('keeps the tracker return fields inline across both Track builds', () => {
    for (const tree of ['dist', 'dist/compliance-off']) {
      const cap = agent('track', tree).split('\n').find(line => line.startsWith('Report cap:')) ?? '';
      for (const field of [
        '<untrusted-issue-body>', 'acceptance criteria', 'TRACE_MAP', 'Issue ID', 'PR link line',
        'Issue type', 'Issue slug', 'SCRUB:', 'SECRET-EXPOSED:',
      ]) expect(cap, `${tree}: ${field}`).toContain(field);
    }
  });
});
