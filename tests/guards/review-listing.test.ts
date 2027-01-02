import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ON = new URL('../../dist/', import.meta.url);
const COMMAND_BUILDS = ['', 'curation-off/', 'compliance-off/', 'curation-compliance-off/'];
const PR_BUILDS = ['', 'compliance-off/'];
const STAMP = '^[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4}([0-9]{2})?$';
const LIST = 'node "$HOME/.devflow/scripts/plan-files.cjs" list reviews';
const EXIT = '; echo "exit=$?"';
const PREFIX = '{worktree}/.devflow/docs/reviews/';
const OUTPUT = 'one `COUNT=<n> STAMPS=<m> DIR=<abs|none>` line';
const BOUNDS = '`0 <= COUNT <= STAMPS <= 1000`';
const LEGACY = 'Only if DIR is `none` and `STAMPS=0`';
const NO_SUMMARY = 'If STAMPS > COUNT, say instead: "A review has no complete summary. If installed, run `/devflow:code-review` again."';
const OLD_SHELL_LISTING = '`ls -1d {worktree}/.devflow/docs/reviews/{branch-slug}/20* 2>/dev/null | sort -r`';

function section(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  return from < 0 || to < 0 ? '' : text.slice(from, to);
}

const CALLERS = [
  { step: 'resolve 0a', file: 'commands/resolve.md', start: '#### Step 0a:', end: '#### Step 0b:', mode: 'open', use: 'Keep DIR `none`' },
  { step: 'resolve 0c', file: 'commands/resolve.md', start: '#### Step 0c:', end: '#### Step 0d:', mode: 'open', use: 'If DIR is a path' },
  { step: 'code-review 0e-i', file: 'commands/code-review.md', start: '#### Step 0d:', end: '### Phase 1:', mode: 'resolved', use: 'Set PRIOR_DIR = DIR' },
  { step: 'validate-branch 5', file: 'skills/git/references/pr/validate-branch.md', start: '\n5. ', end: '\n6. ', mode: 'open', use: 'PASS only' },
] as const;

type Caller = typeof CALLERS[number];

function command(caller: Caller, args = ''): string {
  return `cd '{worktree}' && ${LIST} ${caller.mode}${args}${EXIT}`;
}

function collectReviewListingDefects(caller: Caller, body: string): string[] {
  const step = section(body, caller.start, caller.end);
  if (!step) return ['caller step absent'];
  const stamped = caller.step === 'resolve 0c';
  const commands = [...step.matchAll(/`([^`]*plan-files\.cjs" list reviews[^`]*)`/g)].map(match => match[1]);
  const expected = [command(caller), ...(stamped ? [command(caller, " --stamp '{timestamp}'")] : [])];
  const defects: string[] = [];
  if (commands.length !== expected.length || !expected.every(call => commands.includes(call))) {
    defects.push('expected cd and exit capture, with no slug argument');
  }
  const firstCall = step.indexOf(LIST);
  const pathCheck = /`'` or a control character/.exec(step)?.index ?? -1;
  if (pathCheck < 0 || pathCheck > firstCall) defects.push('worktree path check must precede every list call');
  if (stamped && !(step.indexOf(STAMP) >= 0 && step.indexOf(STAMP) < firstCall)) {
    defects.push('stamp grammar must precede the calls');
  }
  if (/`ls\b[^`]*\/docs\/reviews\//.test(step)) defects.push('shell listing of reviews');
  const result = step.indexOf(OUTPUT);
  const check = step.split('\n').find(line => line.includes(OUTPUT)) ?? '';
  if (!['Accept only `exit=0`', OUTPUT, 'canonical decimal counts', BOUNDS, PREFIX].every(marker => check.includes(marker))) {
    defects.push('requires one successful, consistent list result');
  }
  if (!(firstCall >= 0 && check && firstCall < result && result < step.indexOf(caller.use))) {
    defects.push('check the result before use');
  }
  if (caller.step === 'validate-branch 5') {
    if (!step.includes('PASS only on a valid result with COUNT > 0, else FAIL.') || /BLOCKED/.test(step)) {
      defects.push('step 5 must fail, never block');
    }
  } else if (caller.step === 'resolve 0a') {
    if (!/Else exclude it and report why\./.test(step) || !/Keep DIR `none` for the bug-analysis check/.test(step)) {
      defects.push('discovery must report and exclude bad results, not empty results');
    }
  } else {
    const stopRule = stamped
      ? 'On any other result, stop and report the script\'s reason or the invalid result.'
      : 'Else stop with the reason.';
    if (!check.includes(stopRule)) defects.push('bad result must stop with its reason');
  }
  if (stamped) {
    const legacy = step.indexOf('**Legacy fallback:**');
    const bug = step.indexOf('**5b. Bug analysis fallback**');
    if (!(firstCall < result && result < legacy && legacy < bug)) defects.push('check the result before either fallback');
    if (!step.includes(`**Legacy fallback:** ${LEGACY}`)) defects.push('legacy fallback needs zero stamps');
    if (!/Without a TARGET_DIR after a valid list result/.test(step)) defects.push('only a valid result may reach bug analysis');
    if (!step.includes(NO_SUMMARY)) defects.push('name a review that has no summary');
  }
  return defects;
}

const readBuild = (build: string, file: string): string => readFileSync(new URL(build + file, ON), 'utf8');

function change(body: string, from: string, to: string): string {
  expect(body).toContain(from);
  return body.replace(from, to);
}

describe('compiled review-listing callers', () => {
  for (const caller of CALLERS) {
    const builds = caller.file.startsWith('commands/') ? COMMAND_BUILDS : PR_BUILDS;
    it.each(builds.map(build => [build + caller.file, build] as const))('%s: ' + caller.step, (_file, build) => {
      expect(collectReviewListingDefects(caller, readBuild(build, caller.file))).toEqual([]);
    });

    it(`${caller.step} reports early calls, slug arguments and absent exit capture`, () => {
      const body = readBuild('', caller.file);
      const call = command(caller);
      const early = change(body, caller.start, `${caller.start}\n\`${call}\`\n`);
      const step = section(body, caller.start, caller.end);
      expect(collectReviewListingDefects(caller, early)).toContain('worktree path check must precede every list call');
      for (const bad of [call.replace(EXIT, ` '{branch-slug}'${EXIT}`), call.replace(EXIT, '')]) {
        const edited = body.replace(step, () => change(step, call, bad));
        expect(collectReviewListingDefects(caller, edited)).toContain('expected cd and exit capture, with no slug argument');
      }
    });

    it(`${caller.step} reports a missing success or consistency check`, () => {
      const body = readBuild('', caller.file);
      const step = section(body, caller.start, caller.end);
      const gate = step.split('\n').find(line => line.includes(OUTPUT)) ?? '';
      for (const marker of ['`exit=0`', OUTPUT, BOUNDS, PREFIX]) {
        expect(gate).toContain(marker);
        const bad = body.replace(gate, gate.replace(marker, ''));
        expect(collectReviewListingDefects(caller, bad)).toContain('requires one successful, consistent list result');
      }
      const earlyUse = change(body, caller.start, `${caller.start}\n${caller.use}\n`);
      expect(collectReviewListingDefects(caller, earlyUse)).toContain('check the result before use');
    });

    it(`${caller.step} reports the old shell listing of reviews`, () => {
      const body = readBuild('', caller.file);
      const seeded = change(body, caller.start, `${caller.start}\n${OLD_SHELL_LISTING}\n`);
      expect(collectReviewListingDefects(caller, seeded)).toEqual(['shell listing of reviews']);
    });
  }

  it('reports legacy fallback before the gate and legacy fallback with stamps present', () => {
    const caller = CALLERS[1];
    const body = readBuild('', caller.file);
    const ungated = change(body, LEGACY, 'If no complete review exists');
    const step = section(body, caller.start, caller.end);
    const legacy = step.split('\n').find(line => line.includes('**Legacy fallback:**')) ?? '';
    expect(legacy).not.toBe('');
    const early = change(body.replace(`\n${legacy}\n`, '\n'), caller.start, `${caller.start}\n${legacy}\n`);
    expect(collectReviewListingDefects(caller, ungated)).toContain('legacy fallback needs zero stamps');
    expect(collectReviewListingDefects(caller, early)).toContain('check the result before either fallback');
  });

  it('reports a missing hint for a review that has no summary', () => {
    const caller = CALLERS[1];
    const body = readBuild('', caller.file);
    expect(collectReviewListingDefects(caller, change(body, NO_SUMMARY, ''))).toContain('name a review that has no summary');
  });

  it('reports a stamp command without the preceding stamp grammar', () => {
    const caller = CALLERS[1];
    const body = readBuild('', caller.file);
    expect(collectReviewListingDefects(caller, change(body, STAMP, '.+'))).toContain('stamp grammar must precede the calls');
  });

  it('reports a validate-branch result that blocks pre-flight', () => {
    const caller = CALLERS[3];
    const body = readBuild('', caller.file);
    expect(collectReviewListingDefects(caller, change(body, 'else FAIL.', 'else BLOCKED.'))).toContain('step 5 must fail, never block');
  });

  it.each(['', 'curation-off/'])('takes the manage-debt timestamp from the selected directory (%s)', build => {
    const step = section(readBuild(build, 'commands/resolve.md'), '### Phase 9:', '### Phase 9b:');
    expect(step).toContain('TIMESTAMP: {last part of TARGET_DIR}');
  });
});
