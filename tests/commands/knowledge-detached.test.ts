/**
 * D-DETACHED-HEAD (#382 P02, TP-52) — a knowledge write-back on a detached HEAD is
 * surfaced, not silent.
 *
 * The Knowledge agent never commits on a detached HEAD: that commit becomes
 * unreachable once HEAD moves. It still writes the files, so the skip must carry
 * the paths it left uncommitted (src/assets/agents/knowledge.md), and every command
 * that writes knowledge back must tell the user about them in its final report
 * (src/assets/commands/_partials/_knowledge.mds, `knowledge_writeback` Step 4).
 * Two halves of one contract, so both are checked here, each by a named collector
 * with a known-bad probe over the wording it replaced.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { agentsDir } from '../../src/core/assets.js';
import { compiledBuilds, requireDistFile, requireDistFiles, seedOnce } from '../helpers.js';

const WRITEBACK_HEADING = 'Feature Knowledge Write-Back (Conditional)';
const DETACHED_OUTCOME = 'KB_COMMIT: skipped (detached HEAD) — uncommitted: ';
const DETACHED_GUARD = '1. **Guard.** If `git -C "{worktree}" rev-parse --is-inside-work-tree` is not `true`, skip committing and report `KB_COMMIT: skipped (no branch)`. If `git -C "{worktree}" symbolic-ref -q HEAD` prints nothing (detached HEAD), run step 2\'s change check first; if it finds changes, skip committing and report `KB_COMMIT: skipped (detached HEAD) — uncommitted: ` followed by the paths it listed (of `.devflow/features/index.md` and `.devflow/features/{slug}/KNOWLEDGE.md`), so your caller can tell the user which written files still need a commit on a branch. Never commit on a detached HEAD: that commit becomes unreachable as soon as HEAD moves.';
const STOP_CLAUSES = [
  'Do NOT push.',
  'Do NOT force.',
  'Do NOT amend or rewrite other commits.',
  'The command that spawned you pushes it, if at all, only after it checks it.',
];

/** Keep publication with the caller, after it checks the Knowledge commit. */
function collectCommitProtocolProblems(agentText: string): string[] {
  const protocol = agentText.split(/^## /m).find(section => section.startsWith('Commit Protocol\n')) ?? '';
  const stop = /^\d+\. \*\*Stop there\.\*\*.*$/m.exec(protocol)?.[0];
  if (!stop) return ['no Stop there step in the Commit Protocol'];
  return STOP_CLAUSES.filter(clause => !stop.includes(clause)).map(clause => `missing: ${clause}`);
}

/** Named collector: what the agent's commit guard is missing for the detached case. */
function collectAgentGuardProblems(agentText: string): string[] {
  const guard = /^1\. \*\*Guard\.\*\*.*$/m.exec(agentText)?.[0] ?? '';
  const output = /^KB_COMMIT: .*$/m.exec(agentText)?.[0] ?? '';
  const problems: string[] = [];
  if (!guard) return ['no commit guard'];
  if (!guard.includes('symbolic-ref -q HEAD')) problems.push('guard: no detached-HEAD test');
  if (!guard.includes(`\`${DETACHED_OUTCOME}\``)) problems.push('guard: detached outcome does not list the uncommitted paths');
  if (!guard.includes('Never commit on a detached HEAD')) problems.push('guard: commits on a detached HEAD');
  if (guard !== DETACHED_GUARD) problems.push('guard: detached wording changed');
  if (!output.includes('skipped (detached HEAD) — uncommitted: <paths>')) problems.push('output: detached outcome missing');
  return problems;
}

/** Named collector: whether a compiled write-back surfaces the detached skip to the user. */
function collectSurfacingProblems(commandText: string): string[] {
  const at = commandText.indexOf(WRITEBACK_HEADING);
  if (at === -1) return ['no write-back step'];
  const section = commandText.slice(at);
  const step4 = /\*\*Step 4[^\n]*\n\n([^\n]*)/.exec(section)?.[1] ?? '';
  if (!step4) return ['no Step 4'];
  const problems: string[] = [];
  if (!step4.includes('`KB_COMMIT: skipped (detached HEAD)`')) problems.push('does not key on the detached outcome');
  if (!step4.includes("workflow's final report")) problems.push('not surfaced in the final report');
  if (!step4.includes('name the uncommitted paths')) problems.push('does not name the paths');
  if (!step4.includes('Never commit them yourself')) problems.push('invites the orchestrator to commit');
  const report = section.split('\n').find(line => line.startsWith('Report any `KB_COMMIT: skipped (check:')) ?? '';
  if (!report.includes('`KB_MIGRATION:` in one line each.')) problems.push('check skip and migration lack single-line output');
  return problems;
}

const writebackCommands = () => requireDistFiles().filter(f => requireDistFile(f).includes(WRITEBACK_HEADING));

describe('a detached-HEAD knowledge write-back is surfaced to the user (TP-61)', () => {
  it('the Knowledge agent keeps the detached guard and reports the paths it left uncommitted', () => {
    const builds = compiledBuilds('agents', 'knowledge');
    expect(builds.length).toBeGreaterThan(0);
    for (const { label, text } of builds) expect(collectAgentGuardProblems(text), label).toEqual([]);
  });

  it('every compiled write-back reports detached paths, check skips and migration results', () => {
    const files = writebackCommands();
    expect(files.length, 'non-vacuity: the write-back step is compiled somewhere').toBeGreaterThan(0);
    for (const { label, text } of files.flatMap(file => compiledBuilds('commands', file.replace(/\.md$/, '')))) {
      expect(collectSurfacingProblems(text), label).toEqual([]);
    }
    const real = requireDistFile('implement.md');
    const old = real.replace(/^Report any `KB_COMMIT: skipped \(check:.*\n/m, '');
    expect(collectSurfacingProblems(old)).toEqual(['check skip and migration lack single-line output']);
  });

  it('known-bad probe: the silent skip is reported by both collectors', () => {
    const silentGuard = [
      '1. **Guard.** If `git -C "{worktree}" rev-parse --is-inside-work-tree` is not `true`, or `git -C "{worktree}" symbolic-ref -q HEAD` prints nothing (detached HEAD), skip committing and report `KB_COMMIT: skipped (no branch)`. Never commit on a detached HEAD.',
      'KB_COMMIT: committed <sha> | skipped (no changes) | skipped (no branch) | failed (<reason>)',
    ].join('\n');
    expect(collectAgentGuardProblems(silentGuard)).toEqual([
      'guard: detached outcome does not list the uncommitted paths',
      'guard: detached wording changed',
      'output: detached outcome missing',
    ]);
    const noStep4 = `${WRITEBACK_HEADING}\n\n**Failure handling**: Non-blocking.`;
    expect(collectSurfacingProblems(noStep4)).toEqual(['no Step 4']);
  });
});

describe.each([
  { label: 'Knowledge MDS source', text: readFileSync(join(agentsDir(), 'knowledge.mds'), 'utf-8') },
  ...compiledBuilds('agents', 'knowledge'),
])('$label: commit protocol', ({ text }) => {
  it('reserves the push for the caller after it checks the commit', () => {
    expect(collectCommitProtocolProblems(text)).toEqual([]);
  });

  it.each(STOP_CLAUSES)('reports the missing clause: %s', clause => {
    const incomplete = seedOnce(text, clause, '');
    expect(collectCommitProtocolProblems(incomplete)).toEqual([`missing: ${clause}`]);
  });
});
