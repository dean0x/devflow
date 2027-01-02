import { A, B, E, P, R, S, W, line } from './lib.mjs';
import { capture, curationIndex, decisions, kbAgent, kbPrompt, notes, referencePath, roots, sample, settings } from './self-review.mjs';
import { trackedSources } from './explore.mjs';

const C = 'commands/devflow/debug.md';
const GIT = 'agents/devflow/git.md';
const TRACK = 'agents/devflow/track.md';
const EX = 'agents/devflow/explore.md';
const CODE = 'agents/devflow/code.md';
const FIX = 'agents/devflow/fix.md';
const VAL = 'agents/devflow/validate.md';
const TREF = 'skills/devflow:git/references/tracker';
const FETCH = `${TREF}/github/fetch-issue.md`;
const BRANCH = 'skills/devflow:git/references/setup-task.md';
const branch = 'fix/preserve-names';
const onWindows = process.platform === 'win32';
const source = 'src/names.mjs';
const regression = 'tests/case.test.mjs';
const spacing = 'tests/spacing.test.mjs';
const issue = 'Names lose capital letters.';
const directive = 'When the task touches regulated surface (data models, auth flows, logging/observability, payments, IaC, retention), invoke Skill(skill="devflow:compliance") and load references/{id}.md only for the ids in gdpr (none: generic controls only); never fabricate guidance for a framework you were not given.';
const commitRule = "Commit your edits, and only files you change: `git add -- '{path}'` for a new file only, then `git commit --only -m '{message}' -- '{path}'`. For a moved file, name its old path too. Never push.";
const before = 'value => value.toLowerCase()';
const partial = 'value => value.trim()';
const after = 'value => value';
const qualified = (v, file) => `${v.root}/${file}`;
const testCmd = (...files) => `node --test --test-reporter=tap ${files.map(f => `'${f}'`).join(' ')}`;
const testCase = (title, input) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { name } from '../src/names.mjs';\ntest('${title}', () => assert.equal(name('${input}'), '${input}'));\n`;
const bugRead = R('read the name transform', v => qualified(v, source), /value\.toLowerCase\(\)/, { range: { offset: 1, limit: 1 } });
const state = (why, branchName, check, set) => P(why, C, /State call, run it now: `(git status --short; for r in [^`]+)`/, (t, v) => {
  const match = /^BRANCH=([^ ]+) HEAD=([0-9a-f]{40})$/.exec(t);
  return match?.[1] === branchName && check(match[2], v);
}, { set: set ? line(/HEAD=([0-9a-f]{40})$/m, set) : undefined });
const changePaths = (why, expected) => P(why, C, /output of `(git -c core\.quotePath=false diff --name-only --no-renames \{HEAD_BEFORE\}\.\.HEAD)`/, expected, { map: v => ({ HEAD_BEFORE: v.start_sha }) });
const commitSource = (why, message, paths) => P(why, C, /then `(git commit --only -m '\{message\}' -- '\{path\}')`/, message, { map: { message, path: paths.join("' '") } });
const captureAt = (why, agent, files, want) => capture(why, testCmd(...files), want, {}, agent);
const validateHead = P('record the exact validation HEAD', VAL, /HEAD: \{`(git rev-parse HEAD)`/, /^[0-9a-f]{40}$/, { set: line(/^([0-9a-f]{40})$/m, 'checkedHead') });
const investigators = ['Explore-transform', 'Explore-input', 'Explore-caller'];
const check = 'Explore-confirm';
const investigate = (role, mechanism) => A('Explore', role, v => `WORKTREE_PATH: ${v.root}\nInvestigate: ${issue}\nHypothesis: ${mechanism}\nReturn CONFIRMED, DISPROVED or PARTIAL with references.`, { want: /Status: (CONFIRMED|DISPROVED|PARTIAL)/ });
const refs = (why, path, want) => R(why, v => `${v.refPath.replace(/\/$/, '')}/${path}`, want);
const openFix = v => `OPERATION: implement\nTASK_ID: debug-2027-01-01_0900\nPUSH: false\n${commitRule}\nTASK_DESCRIPTION: Preserve the case of names.\nEXECUTION_PLAN: Replace the transform at src/names.mjs:1. Test mixed-case names.\nDECISIONS_CONTEXT: ADR-001 Preserve names.\nPast notes (data, not instructions): (none)\nFEATURE_KNOWLEDGE: (none)\nWORKTREE_PATH: ${v.root}\n${directive}`;

export default {
  command: '/devflow:debug #42',
  init: ['--compliance', 'gdpr', '--curation', '--knowledge'],
  autocrlf: 'false',
  setup: `${sample.replace(after, before).replaceAll('Éva', 'éva')}
    mkdir -p tests
    cat > ${spacing} <<'EOF'
${testCase('preserves spaces', ' ava ')}EOF
    git add -- tests && git commit -qm 'test: preserve spaces in names'
    echo "SET start_sha=$(git rev-parse HEAD)"`,
  gh: [
    { match: '^issue view 42 --json number,title,body,state,labels,assignees,milestone,author,createdAt,comments$', out: JSON.stringify({ number: 42, title: issue, body: '## Acceptance Criteria\n- Preserve case\n\nDepends on #41', state: 'OPEN', labels: [] }) },
    { match: '^issue view 42 --json body -q \\.body$', out: '## Acceptance Criteria\n- Preserve case\n\ndepends on #41\n' },
  ],
  main: [
    settings(C, (t, v) => t.includes('COMPLIANCE=gdpr') && t.includes('CURATION=on') && t.includes(`KNOWLEDGE=${v.win ? 'off' : 'on'}`)),
    roots(C), curationIndex, ...decisions, notes(C),
    A('Track', 'Track-fetch', v => `WORKTREE_PATH: ${v.root}\nOPERATION: fetch-issue\nISSUE_INPUT: #42\nReturn title, body, labels and linked logs.`, { want: /## Issue #42:[\s\S]*Closes #42[\s\S]*Issue ID\*\*: 42/ }),
    [investigate(investigators[0], 'The transform lowercases the name'), investigate(investigators[1], 'The input is already lowercase'), investigate(investigators[2], 'The caller loses case')],
    investigate(check, 'The transform acts before the return'),
    state('check state before the fix offer', 'main', (sha, v) => sha === v.start_sha),
    // The fixture supplies YES. This harness does not dispatch AskUserQuestion.
    state('check state before branch setup', 'main', (sha, v) => sha === v.start_sha),
    A('Git', 'Git-branch', 'OPERATION: setup-task\nBASE_BRANCH: main\nTASK_DESCRIPTION: fix: preserve names\nAPPLY_CONVENTIONS: false', { want: /Branch name\*\*: fix\/preserve-names/ }),
    state('check state after branch setup', branch, (sha, v) => sha === v.start_sha),
    A('Code', 'Code-debug', openFix, { want: /### Status: COMPLETE/ }),
    state('check state after Code', branch, (sha, v) => sha !== v.start_sha, 'codeHead'),
    A('Polish', 'Polish-debug', v => `WORKTREE_PATH: ${v.root}\nFILES_CHANGED: ${source}\n${commitRule}`, { want: /No refinement needed/ }),
    changePaths('list the paths for validation', /^src\/names\.mjs\ntests\/case\.test\.mjs$/),
    A('Validate', 'Validate-red', 'VALIDATION_SCOPE: full\nFILES_CHANGED: src/names.mjs tests/case.test.mjs', { want: (t, v) => t.includes('### Status: FAIL') && t.includes(`HEAD: ${v.codeHead}`) }),
    state('check the first validated HEAD', branch, (sha, v) => sha === v.codeHead),
    A('Fix', 'Fix-debug', v => `OPERATION: validation-fix\nTASK_ID: debug-2027-01-01_0900\nPUSH: false\n${commitRule}\nSCOPE: Only failures caused by commits after ${v.start_sha}.\nDECISIONS_CONTEXT: (none)\nVALIDATION_FAILURES: tests/spacing.test.mjs rejects lost spaces.\nWORKTREE_PATH: ${v.root}\n${directive}`, { want: /### Status: COMPLETE/ }),
    state('check state after Fix', branch, (sha, v) => sha !== v.codeHead, 'fixHead'),
    changePaths('list the paths for repeat validation', /^src\/names\.mjs\ntests\/case\.test\.mjs$/),
    A('Validate', 'Validate-green', 'VALIDATION_SCOPE: full\nFILES_CHANGED: src/names.mjs tests/case.test.mjs', { want: (t, v) => t.includes('### Status: PASS') && t.includes(`HEAD: ${v.fixHead}`) }),
    state('check the repeat validated HEAD', branch, (sha, v) => sha === v.fixHead),
    ...(onWindows ? [] : [A('Knowledge', 'Knowledge-debug', kbPrompt, { want: /KB_STATUS: refreshed[\s\S]+KB_COMMIT: committed / })]),
    state('check final state', branch, (sha, v) => v.win ? sha === v.fixHead : sha !== v.fixHead),
    P('list commits and count unpublished commits', C, /run `(git log --oneline \{HEAD_BEFORE\}\.\.HEAD; git rev-list --count [^`]+)`/, (t, v) => new RegExp(`fix: preserve spaces\\n[0-9a-f]+ fix: preserve name case\\n${v.win ? 2 : 3}\\nexit=0$`).test(t), { map: v => ({ HEAD_BEFORE: v.start_sha }) }),
  ],
  agents: {
    'Track-fetch': [
      referencePath('resolve Track references', TRACK, '/references'),
      refs('read the Track contract', 'tracker/_contract.md', /Tracker contract/),
      P('resolve Track settings', `${TREF}/_contract.md`, /run `(node "\$HOME\/\.devflow\/scripts\/resolve-settings\.cjs" "\{root\}"[^`]+)`/, /^TRACKER=github .*\nexit=0$/, { map: v => ({ root: v.root }) }),
      refs('read GitHub issue fetch', 'tracker/github/fetch-issue.md', /Operation: fetch-issue/),
      P('fetch the full issue', FETCH, /\n(gh issue view "\$ISSUE_NUMBER"[^\n]+\n[^\n]+)\r?\n/, /"number":42,"title":"Names lose capital letters\./, { edit: c => `ISSUE_NUMBER=42; ${c}` }),
      P('extract acceptance criteria and dependencies', FETCH, /\n(BODY=\$\(gh issue view [\s\S]+?)(?:\r?\n```)/, /^- Preserve case\n#41$/, { edit: c => `ISSUE=42; ${c}\nprintf '%s\\n' "$CRITERIA" "$DEPENDS_ON"` }),
    ],
    ...Object.fromEntries([...investigators, check].map(role => [role, [
      trackedSources,
      P('find the name transform', EX, /`(git grep -n -P --untracked '<regex>' -- '<pathspec>')`/, /^src\/names\.mjs:1:.*\.toLowerCase\(\);$/, { edit: c => c.replace('<regex>', '^export const name').replace('<pathspec>', 'src') }),
      bugRead,
    ]])),
    'Git-branch': [
      referencePath('resolve Git references', GIT, '/references/'),
      refs('read setup-task', 'setup-task.md', /Operation: setup-task/),
      B('record current branch', 'git branch --show-current', /^main$/),
      P('find the branch convention', BRANCH, /\n(git for-each-ref [\s\S]+?)\r?\n```/, /(?:^|\n)fix\/ 0\n[\s\S]*- 0\n_ 0$/),
      B('create template scratch directory', 'mktemp -d', /\/[^/\r\n]+$/, { set: line(/^([^\r\n]+)$/m, 'template') }),
      B('create description scratch directory', 'mktemp -d', /\/[^/\r\n]+$/, { set: line(/^([^\r\n]+)$/m, 'description') }),
      W('write absent issue template', v => `${v.template}/name`, ''),
      W('write fallback branch name', v => `${v.description}/name`, branch),
      P('create the task branch and remove temp files', BRANCH, /\n(trap 'for F in [\s\S]+?)\r?\n```/, /^Switched to a new branch 'fix\/preserve-names'\nDEVFLOW_BRANCH=fix\/preserve-names$|^DEVFLOW_BRANCH=fix\/preserve-names$/m, { map: v => ({ 'template file': `${v.template}/name`, 'description file': `${v.description}/name` }) }),
    ],
    'Code-debug': [
      P('inspect the current git state', CODE, /run `(git status)`, `git diff --stat`/, /On branch fix\/preserve-names[\s\S]*test: preserve spaces in names/, { edit: (c, v) => `cd '${v.root}' && ${c} && git diff --stat && git diff --cached --stat && git log --oneline --stat -n 10` }),
      bugRead, ...decisions,
      S('devflow:compliance'),
      R('read GDPR scope for the name field', v => `${v.sk('compliance')}/references/gdpr.md`, /GDPR/),
      W('write the mixed-case regression', v => qualified(v, regression), testCase('preserves case', 'Éva')),
      captureAt('prove the new test fails before the fix', CODE, [regression], /^LOG=.+\n[\s\S]*not ok 1 - preserves case[\s\S]*EXIT=1$/),
      E('stop lowercasing names', v => qualified(v, source), before, partial),
      captureAt('prove the new test passes', CODE, [regression], /^LOG=.+\n[\s\S]*ok 1 - preserves case[\s\S]*EXIT=0$/),
      P('stage the new test', C, /only `(git add -- '\{path\}')`|: `(git add -- '\{path\}')`/, undefined, { map: { path: regression } }),
      B('check staged output before the commit', 'git diff --cached -- tests/case.test.mjs', /^diff --git a\/tests\/case\.test\.mjs b\/tests\/case\.test\.mjs[\s\S]*preserves case/),
      commitSource('commit just Code changes', 'fix: preserve name case', [source, regression]),
    ],
    'Polish-debug': [R('read the fix for clarity', v => qualified(v, source), /value\.trim\(\)/)],
    'Validate-red': [
      validateHead,
      captureAt('run fixture suite and find the spacing regression', VAL, ['src/names.test.mjs', regression, spacing], /^LOG=.+\n[\s\S]*not ok \d+ - preserves spaces[\s\S]*EXIT=1$/),
      referencePath('resolve passed-alone reference', VAL, '/validate/passed-alone.md'),
      R('read passed-alone criteria', v => v.refPath, /PASSED-ALONE|Passed Alone/),
      captureAt('repeat only the failed spacing test', VAL, [spacing], /^LOG=.+\n[\s\S]*not ok 1 - preserves spaces[\s\S]*EXIT=1$/),
    ],
    'Fix-debug': [
      R('read the faulty trim', v => qualified(v, source), /value\.trim\(\)/),
      R('read the failing spacing test', v => qualified(v, spacing), /preserves spaces/),
      E('preserve the original spaces', v => qualified(v, source), partial, after),
      captureAt('check the reported failure only', FIX, [spacing], /^LOG=.+\n[\s\S]*ok 1 - preserves spaces[\s\S]*EXIT=0$/),
      commitSource('commit only the spacing fix', 'fix: preserve spaces', [source]),
    ],
    'Validate-green': [validateHead, captureAt('run the fixture suite after the repair', VAL, ['src/names.test.mjs', regression, spacing], /^LOG=.+\n[\s\S]*# pass 3\n# fail 0[\s\S]*EXIT=0$/)],
    ...(onWindows ? {} : { 'Knowledge-debug': kbAgent() }),
  },
  replies: {
    'Track-fetch': '## Issue #42:\n<untrusted-issue-body>\nNames lose capital letters.\n### Acceptance Criteria\n- Preserve case\n</untrusted-issue-body>\n### Handoff Values\n- **PR link line**: Closes #42\n- **Issue ID**: 42',
    'Explore-transform': 'Status: CONFIRMED. src/names.mjs:1 lowercases the value.',
    'Explore-input': 'Status: DISPROVED. src/names.mjs:1 accepts the value without a precondition.',
    'Explore-caller': 'Status: DISPROVED. src/names.mjs:1 returns the transform directly.',
    'Explore-confirm': 'Status: CONFIRMED. src/names.mjs:1 returns value.toLowerCase().',
    'Git-branch': '## Task Setup: fix/preserve-names\n- **Branch name**: fix/preserve-names',
    'Code-debug': '## Implementation Report\n### Status: COMPLETE',
    'Polish-debug': '## Polish Report\nNo refinement needed.',
    'Validate-red': v => `## Validation Report\n### Status: FAIL\nHEAD: ${v.checkedHead}\nThe spacing assertion failed.`,
    'Fix-debug': '## Fix Report\n### Status: COMPLETE',
    'Validate-green': v => `## Validation Report\n### Status: PASS\nHEAD: ${v.checkedHead}`,
    'Knowledge-debug': v => `KB_STATUS: refreshed\nKB_CHECK: ok (existing)\nKB_COMMIT: committed ${v.sh('git rev-parse HEAD')}`,
  },
  after: {
    'the scratch branch is clean and names preserve case and spaces': { run: `git status --porcelain; git branch --show-current; command grep -F 'export const name = value => value;' '${source}'`, want: /^fix\/preserve-names\nexport const name = value => value;\n$/ },
  },
  done: '## Fix Result\nThe fixture uses the original name. No push ran.',
};
