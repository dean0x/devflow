import fs from 'node:fs';
import path from 'node:path';
import { A, B, E, P, POLICY, R, S, SETTINGS, W, line } from './lib.mjs';

const I = 'commands/devflow/implement.md';
const agent = name => `agents/devflow/${name}.md`;
const git = name => `skills/devflow:git/references/${name}.md`;
const pr = git('pr/ensure-pr-ready');
const kbRef = 'skills/devflow:agent-references/references/commands/knowledge-evidence.md';
const planRel = '.devflow/docs/design/names.md';
const branch = 'feat/42-names';
const branch_slug = branch.replace('/', '-');
const slug = 'names';
const evidenceRel = `.devflow/docs/evidence-${branch_slug}.md`;
const handoffRel = `.devflow/docs/handoff-${branch_slug}.md`;
const names = 'names/name.mjs';
const test = 'names/name.test.mjs';
const sha = /^[a-f0-9]{40}$/;
const exit0 = /^exit=0$/;
const at = rel => v => `${v.root}/${rel}`;
const plan = at(planRel);
const evidence = at(evidenceRel);
const kb = '.devflow/features/names/KNOWLEDGE.md';
const kbContext = `--- Feature knowledge: names ---\nKB: ${kb}\nRules:\n- **KB-AP-1** Keep the display format separate from storage.`;
const handoff = at(handoffRel);
const map = v => ({ worktree: v.root, root: v.root, branch_slug, PLAN_FILE: plan(v), TEST_PLAN_FILE: evidence(v), EVIDENCE_FILE: evidence(v), TEST_PLAN_SHA256: flow.digest, PR_NUMBER: 7, FEATURE_SLUG: slug, slug, ...v });
const flow = {}; // Values that the caller passes between separate model conversations.
const record = (re, key) => (text, v) => { line(re, key)(text, v); flow[key] = v[key]; };
const ref = (why, file, re, want, options = {}) => P(why, file, re, want, { map, ...options });
const run = (why, re, want, options = {}) => ref(why, I, re, want, options);
// flow.mjs gives a `from` step only command and description. Keep the installed
// text lookup for the calls that also need the Bash tool's timeout field.
const timed = ({ from: [file, re], map: variables, edit, ...step }, timeout) => ({
  ...step,
  input: v => {
    const match = re.exec(v.prompt(file));
    if (!match?.[1]) throw new Error(`prompt text not found: ${file} ${re}`);
    const values = { ...v, ...(typeof variables === 'function' ? variables(v) : variables) };
    const text = match[1].replace(/\{([\w -]+)\}/g, (token, key) => Object.hasOwn(values, key) ? values[key] : token);
    return { command: edit ? edit(text, v) : text, description: step.why, timeout };
  },
});
const spawn = (type, role, text, want) => {
  const step = A(type, role, text);
  return { ...step, input: v => { const input = step.input(v); return { ...input, prompt: `${input.prompt.slice(role.length + 6)}\nROLE=${role}` }; }, want };
};
const temp = key => B(`make temp folder for ${key}`, 'mktemp -d', /^(?:[A-Za-z]:)?\/[^\n]+$/, { set: line(/^(.+)$/, key) });
const eraseName = (key, file) => B(`remove ${file}`, v => `rm -- "${v[key]}/${file}" && rmdir -- "${v[key]}"`);
const normal = "export const displayName = name => name;";
const trimmed = "export const displayName = name => name.trim();";
const repaired = "export const displayName = name => name.trim() || 'Unnamed';";
const planText = `---
status: APPROVED
issue: 42
title: Display names
execution-strategy: SEQUENTIAL_CODE_AGENTS
design: sample.html
---
# Display names

## Overview
Trim space from a display name. Use Unnamed for an empty name.

## Acceptance Criteria
- AC-1: Trim space and provide a default.
- AC-2: Show the change in the PR title.

## Implementation Plan
1. Trim both ends.
2. Add a test for an unchanged name.

## Patterns to Follow
- Keep display formatting separate from storage.

## Known limits
- Preserve all internal space.

## PR Description Guidance
- Problem Being Solved: Space in names.

## Test Plan
- [ ] TP-1 (AC-1) Normalize a display name — method:local
- [ ] TP-2 (AC-2) Check the feature title — method:local
`;
const sections = planText.split('\n');
const planRead = (heading, want) => {
  const index = heading ? sections.indexOf(`## ${heading}`) : 0;
  const end = sections.findIndex((text, i) => i > index && text.startsWith('## '));
  return R(heading || 'plan frontmatter', plan, want, { range: { offset: index + 1, limit: end - index } });
};
const overview = () => planRead('Overview', /Trim space/);
const criteria = () => planRead('Acceptance Criteria', /AC-2/);
const steps = () => planRead('Implementation Plan', /Trim both ends/);
const patterns = () => planRead('Patterns to Follow', /from storage/);
const limits = () => planRead('Known limits', /internal space/);
const planSections = 'PLAN_SECTIONS: Overview, Implementation Plan, Patterns to Follow, Known limits, Acceptance Criteria';
const execPlan = v => `PLAN_FILE: ${plan(v)}\n${planSections}`;
const assertFile = (title, input, text) => R(title, at(input), text);
const hashPlan = (why, first = false) => run(why, /`(node "\$HOME\/\.devflow\/scripts\/plan-files\.cjs" hash '\{PLAN_FILE\}')`/, (text, v) => first ? /^SHA256=[a-f0-9]{64}$/.test(text) : text === `SHA256=${v.planSHA}`, first ? { set: line(/^SHA256=(\w+)$/, 'planSHA') } : {});
const checkTp = (why, deferred = false, file = I) => ref(why, file, /(node "\$HOME\/\.devflow\/scripts\/verify-evidence\.cjs" check tp '\{TEST_PLAN_FILE\}' --sha256 '\{TEST_PLAN_SHA256\}'(?:; echo "exit=\$\?")?)/, file === I ? exit0 : undefined, { edit: command => deferred ? command.replace(/(;|$)/, " --ids 'TP-2'$1") : command });
const claim = (what, key, token, want, tp = false) => run(what, /\n(cd "\{worktree\}" && node "\$HOME\/\.devflow\/scripts\/verify-evidence\.cjs" claim [^\n]+)/, want, {
  edit: (c, v) => c.replace('<head>', flow[key] ?? v[key]).replace('gate[:changed-only]|TP-<n>=<PASS|FAIL|SKIP>[:<exit>] ...', tp ? `--tp-sha256 '${flow.digest}' ${token}` : token),
});
const gitRoot = type => ref('Git reference directory', agent(type), /(d="\$\{CLAUDE_CONFIG_DIR:-\}";[^\n`]+printf '%s\\n' "\$d\/skills\/devflow[.:]git\/references\/?")/, /\/skills\/devflow[.:]git\/references\/?$/, { set: (text, v) => { v.refs = text.trim().replace(/\/$/, ''); } });
const gitRead = (file, want) => R(`read ${file}`, v => `${v.refs}/${file}.md`, want);
const readKb = () => assertFile('read KB rules', kb, /KB-AP-1/);
const kbSkill = 'skills/devflow:apply-feature-knowledge/SKILL.md';
const applyKb = (locate = false) => [
  ref('verify the KB path before Read', kbSkill, /`(r='\{worktree\}';f=\$r\/\.devflow\/features;[^`]+&&echo OK)`/, /^OK$/),
  ...(locate ? [ref('locate a verified KB heading without an index', kbSkill, /`(command grep -n '\^## ' '<checked path>')`/, /^9:## Rules$/, { edit: (c, v) => c.replace('<checked path>', at(kb)(v)) })] : []),
  R('read only the verified rule', at(kb), /KB-AP-1/, { range: { offset: 9, limit: 2 } }),
];
const readIndex = () => assertFile('read KB index', '.devflow/features/index.md', /\[names\/\]/);
const diff = () => run('files changed from the base', /`(git diff --name-only --diff-filter=d \{BASE_REF\}\.\.\.HEAD)`/, /^\.devflow\/conventions\.md\nnames\/name\.mjs\nnames\/name\.test\.mjs$/, { map: v => ({ BASE_REF: v.baseSHA }) });
const status = (why, key) => B(why, 'git rev-parse HEAD', sha, { set: key ? record(/^([a-f0-9]{40})$/, key) : undefined });
const capture = (type, why, command, want) => timed(ref(why, agent(type), /`(LOG=\$\(mktemp\); echo "LOG=\$LOG"; <command>[^`]+)`/, want, { edit: c => c.replace('<command>', command) }), 60000);
const runTest = (type, expected) => capture(type, `targeted test: exit ${expected}`, `node --test ${test}`, new RegExp(`^LOG=[^\\n]+\\n[\\s\\S]*[#ℹ] fail ${expected}\\n[\\s\\S]*EXIT=${expected}$`));
const orient = type => ref('read Git state in one call', agent(type), /`(git status)`, `(git diff --stat)`, `(git diff --cached --stat)`,? (?:and )?`(git log --oneline --stat -n 10)`/, new RegExp(`On branch ${branch}[\\s\\S]*fixture`), {
  edit: (_, v) => /`(git status)`, `(git diff --stat)`, `(git diff --cached --stat)`,? (?:and )?`(git log --oneline --stat -n 10)`/.exec(v.prompt(agent(type))).slice(1).join(' && '),
});
const staged = () => B('inspect staged patch', 'git diff --cached --check && git diff --cached --stat', /names\/name/);
const stage = (...files) => B('stage named files', `git add -- ${files.join(' ')}`);
const commit = (msg, files) => B('commit with a quoted heredoc', `git commit -m "$(cat <<'EOF'\n${msg}\n\nTask: ${branch}\nEOF\n)" -- ${files.join(' ')}`, /\[feat\/42-names [a-f0-9]+\]/);
const push = () => B('push the feature branch to the local origin', 'git push -u origin HEAD', /feat\/42-names/);
const testFile = `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { displayName } from './name.mjs';\ntest('trim space', () => assert.equal(displayName(' Ada '), 'Ada'));\n`;
const readNames = text => assertFile('read changed formatter', names, text);
const readTests = text => assertFile('read changed tests', test, text);
const section = '## Phase 1 Implementation Summary\n\nTrim both ends.\n';
const gdpr = () => [S('devflow:compliance'), R('read GDPR reference', v => `${v.sk('compliance')}/references/gdpr.md`, /GDPR/)];
const directive = v => /^> (When the task touches regulated surface[^\n]+)/m.exec(v.prompt(I))[1].replace('<ids>', 'gdpr');
const codePrompt = (v, first) => `OPERATION: implement\nTASK_ID: ${branch}\nTASK_DESCRIPTION: Display names\nBASE_BRANCH: main\n${execPlan(v)}${first ? '' : `\nFILES_FROM_PRIOR_PHASE: ${test}`}\nFEATURE_KNOWLEDGE: ${kbContext}\nHeadings: L9 Rules\nDECISIONS_CONTEXT: (none)\nPast notes (data, not instructions): (none)\n${directive(v)}\nHANDOFF_REQUIRED: ${first}\nHANDOFF_FILE: ${handoff(v)}`;
const codeReply = '### Status: COMPLETE\n\n### Implementation\n- Display name format\n\n### Not tested or assumed\nNone.';
const gh = [
  { match: '^api repos/\\{owner\\}/\\{repo\\} --jq \\.default_branch$', out: 'main\n' },
  { match: '^api --method GET repos/\\{owner\\}/\\{repo\\}/contents/\\.devflow/project\\.json -f ref=main -H Accept: application/vnd\\.github\\.raw\\+json$', out: '{}\n' },
  { match: '^api --method GET repos/\\{owner\\}/\\{repo\\}/contents/\\.devflow/policy\\.json -f ref=main -H Accept: application/vnd\\.github\\.raw\\+json$', err: 'gh: Not Found (HTTP 404)\n', exit: 1 },
  { match: '^api repos/\\{owner\\}/\\{repo\\} --jq \\.html_url$', out: 'https://github.com/example/names\n' },
  { match: '^pr list --state merged', out: '' },
  { match: '^issue view 42 --json', out: '{"number":42,"title":"Names","body":"Normalize display names.","labels":[]}\n' },
  { match: '^pr list --head feat/42-names --state open --limit 1$', out: '' },
  { match: '^pr create --title feat\\(names\\): display names --body-file .+ --base=main$', out: 'https://example.invalid/pull/7\n' },
  { match: '^pr view --json isCrossRepository --jq \\.isCrossRepository$', out: 'false\n' },
  { match: '^pr view --json baseRefName --jq \\.baseRefName$', out: 'main\n' },
  { match: '^pr view 7 --json title,body,labels$', out: '{"title":"feat(names): display names","body":"Names","labels":[]}\n' },
  { match: '^pr checks 7 --json name,state,bucket,workflow$', out: '[{"name":"unit","state":"SUCCESS","bucket":"pass","workflow":"CI"}]\n' },
  { match: '^pr edit 7 --body-file ', out: 'https://example.invalid/pull/7\n' },
  { match: '^pr comment 7 --body-file ', out: 'https://example.invalid/pull/7#issuecomment-1\n' },
];
const ghLog = v => fs.readFileSync(path.join(v.home, '..', 'out', 'gh.log'), 'utf8').trim().split('\n').filter(Boolean).map(row => JSON.parse(row));
const postedBody = entry => Object.values(entry?.files ?? {})[0];
const prepareGh = (text, v) => {
  line(/^([a-f0-9]{40})$/, 'head')(text, v);
  const body = postedBody(ghLog(v).find(entry => entry.argv[0] === 'pr' && entry.argv[1] === 'create'));
  if (!body?.includes('Closes #42') || !body.includes('<!-- devflow:test-plan -->')) throw new Error('PR create did not send the admitted body');
  const facts = { body, number: 7, isCrossRepository: false, headRefOid: v.head, baseRefOid: v.baseSHA, author: { login: 'fixture' }, comments: [], reviews: [] };
  // The table has no state. Model a reviewer who ticks both boxes between the
  // initial snapshot and splice. Splice reads the new body twice, then edit and
  // read-back must preserve it. The final check inspects the actual edit bytes.
  const reviewed = body.replace(/^- \[ \] (TP-[12] )/gm, '- [x] $1');
  fs.writeFileSync(path.join(v.home, '..', 'gh.json'), JSON.stringify([...gh,
    { match: '^pr view 7 --json headRefOid,mergeable,state$', out: JSON.stringify({ headRefOid: v.head, mergeable: 'MERGEABLE', state: 'OPEN' }) },
    { match: '^pr view 7 --json body,comments,reviews,author,headRefOid,baseRefOid,isCrossRepository,number$', out: JSON.stringify(facts) },
    { match: '^pr view 7 --json body$', out: JSON.stringify({ body: reviewed }) },
  ]));
};
const kbState = key => [
  ref(`knowledge ${key} HEAD`, kbRef, /`(git -C '\{worktree\}' rev-parse --verify HEAD; echo "exit=\$\?")`/, /^[a-f0-9]{40}\nexit=0$/, { set: line(/^([a-f0-9]{40})/m, key) }),
  ref(`knowledge ${key} status`, kbRef, /`(git -C '\{worktree\}' status --porcelain --untracked-files=all; echo "exit=\$\?")`/, exit0),
];
const kbCheck = file => ref('check the knowledge base before write-back', file, /`(\(cd -P '\{worktree\}'[^`]+knowledge-okf\.cjs" check '[^']+'\); echo "exit=\$\?")`/, /^KB_CHECK: ok \(existing\) — paths: \.devflow\/features\/[^\n]+\nexit=0$/);
const kbGit = (why, re, want, extra = {}) => ref(why, agent('knowledge'), re, want, {
  edit: (cmd, v) => `${/`(kb_git\(\) \{ env -i [^`]+)`/.exec(v.prompt(agent('knowledge')))[1].replace('{worktree}', v.root)} kb_git rev-parse --show-toplevel && ${cmd}`,
  ...extra,
});
const checkState = key => ref(`QA ${key} tree and patch`, agent('test'), /`(git diff --no-ext-diff --no-textconv --binary HEAD \| shasum)`/, (text, v) => /^[a-f0-9]{40}\n[a-f0-9]{40}  -$/.test(text) && (key === 'before' || text === v.before), {
  edit: cmd => `set -o pipefail; git rev-parse HEAD && git status --porcelain && ${cmd}`,
  set: key === 'before' ? (t, v) => { v.before = t.trim(); } : (t, v) => { line(/^([a-f0-9]{40})/m, 'head')(t, v); },
});
const qa = (role, deferred, command, outcome) => [
  overview(), criteria(), steps(), patterns(), limits(),
  checkTp(`${role}: check digest before test`, deferred, agent('test')),
  ref('locate test plan heading', agent('test'), /`(command grep -n '\^## ' '\{TEST_PLAN_FILE\}')`/, /^1:## Test Plan\n\d+:## Claims$/, { set: line(/\n(\d+):## Claims/, 'claimLine') }),
  ref('count evidence lines', agent('test'), /`(command wc -l < '\{TEST_PLAN_FILE\}')`/, (t, v) => Number(t.trim()) >= Number(v.claimLine)),
  R('read bound Test Plan range', evidence, /TP-1[\s\S]*TP-2/, { range: { offset: 1, limit: 4 } }),
  checkState('before'),
  capture('test', role, command, new RegExp(`^LOG=[^\\n]+\\n[\\s\\S]*${deferred ? 'feat\\(names\\): display names' : `[#ℹ] fail ${outcome}`}[\\s\\S]*EXIT=${outcome}$`)),
  checkState('after'),
  { ...checkTp(`${role}: check digest after test`, deferred, agent('test')), set: (_, v) => { flow[role] = v.head; } },
];
const testPrompt = (v, deferred) => `PR: ${deferred ? '7\nPR_TESTS_ONLY: true' : 'none'}\nWORKTREE_PATH: ${v.root}\nORIGINAL_REQUEST: Display names\n${execPlan(v)}\nFILES_CHANGED: ${names}, ${test}\nTEST_PLAN_FILE: ${evidence(v)}\nTEST_PLAN_SHA256: ${flow.digest}${deferred ? '\nTEST_PLAN_IDS: TP-2' : ''}`;
const qaReply = (role, seq, outcome) => () => `### Status: ${outcome}\n\nDeferred TPs: ${seq === 1 ? 'TP-2' : 'none'}\n\n### Test Plan Evidence\nHEAD: ${flow[role]}\n\n| TP | Outcome | Scenarios | Command | Exit |\n|---|---|---|---|---|\n| TP-${seq} | ${outcome} | S1 | scenario | ${outcome === 'PASS' ? 0 : 1} |${seq === 1 ? '\n| TP-2 | SKIP | S2 | — | — |' : ''}`;

export default {
  command: `/devflow:implement ${planRel}`,
  init: ['--compliance', 'gdpr', '--curation', '--knowledge', '--gate-level', 'full'],
  autocrlf: process.platform === 'win32' ? 'true' : 'false',
  gh,
  setup: `
    node '${path.resolve(process.argv[4]).replaceAll('\\', '/').replaceAll("'", "'\\''")}' design --enable
    mkdir -p names .devflow/docs/design .devflow/curation .devflow/features/names
    printf '.devflow/*\\n!.devflow/conventions.md\\n!.devflow/policy.json\\n!.devflow/project.json\\n.claudeignore\\n!.devflow/features/\\n' > .gitignore
    printf '.gitignore text eol=lf\\n' > .gitattributes
    cat > ${names} <<'SOURCE'
${normal}
SOURCE
    printf '<title>Display names</title>\\n' > sample.html
    cat > .devflow/features/index.md <<'INDEX'
---
okf_version: "0.3"
---

# Feature Knowledge

* [names/](names/KNOWLEDGE.md) - Format a display name.
INDEX
    cat > .devflow/features/names/KNOWLEDGE.md <<'KB'
---
okf_version: "0.3"
type: feature
title: Names
---

# Names

## Rules
- **KB-AP-1** Keep the display format separate from storage.
KB
    git add -- .gitignore .gitattributes names sample.html .devflow/features
    git commit -qm fixture
    git init -q --bare ../origin.git
    git remote add origin ../origin.git
    git push -q -u origin main
    git remote set-head origin main
    cat > ${planRel} <<'PLAN'
${planText.trimEnd()}
PLAN
    printf '# Decisions\\n\\nNo active decisions.\\n' > .devflow/curation/index.md
    cat > .devflow/docs/qa.test.mjs <<'QA'
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayName } from '../../names/name.mjs';
test('use a default for blank names', () => assert.equal(displayName(' '), 'Unnamed'));
QA`,
  main: [
    B('record the starting branch', 'git branch --show-current', /^main$/),
    run('resolve the roots', /(node "\$HOME\/\.devflow\/scripts\/resolve-root\.cjs" "\{start\}"; echo "exit=\$\?")/, (t, v) => t === `WORKTREE=${v.root}\nLEDGER=${v.root}\nexit=0`, { map: v => ({ start: v.root }) }),
    { ...POLICY(I), want: /^EVIDENCE_POLICY=required SOURCE=\S+ REF=\S+ .*ISSUE_REQUIRED=true APPLY_CONVENTIONS=true REQUIRE_NON_AUTHOR_APPROVAL=true\nexit=0$/ },
    { ...SETTINGS(I), want: (t, v) => new RegExp(`^TRACKER=github TRACKER_SOURCE=\\w+ TRACKER_WARN=none SITE=none KEY=none REVIEW_PUBLICATION=auto COMPLIANCE=gdpr MEMORY=\\w+ CURATION=on KNOWLEDGE=${v.win ? 'off' : 'on'} GATE_LEVEL=full\\nexit=0$`).test(t) },
    run('locate plan headings and line count', /``(set -o pipefail; command grep -n -E [^\n]+?)``/, /^\d+:## Overview[\s\S]*## Test Plan\ngrep=0\n\s*\d+\nwc=0\n\s*1\ntail=0$/),
    planRead(null, /execution-strategy: SEQUENTIAL_CODE_AGENTS/), overview(), criteria(), steps(), limits(), planRead('PR Description Guidance', /Space in names/),
    hashPlan('bind the plan hash', true),
    spawn('Track', 'Track-issue', v => `OPERATION: prepare-task-issue\nISSUE_INPUT: 42\nISSUE_REQUIRED: true\nPLAN_ARTIFACT_PATH: ${plan(v)}`, /\*\*PR link line\*\*: Closes #42/),
    spawn('Git', 'Git-setup', 'OPERATION: setup-task\nBASE_BRANCH: main\nISSUE_ID: 42\nISSUE_TYPE: feature\nISSUE_SLUG: names\nTASK_DESCRIPTION: Display names\nAPPLY_CONVENTIONS: true', /\*\*Branch name\*\*: feat\/42-names/),
    run('create evidence folders safely', /\n(test "\$\(git -C '\{worktree\}' rev-parse --show-toplevel\)"[^\n]+)/),
    run('seed the two test plan entries', /(node "\$HOME\/\.devflow\/scripts\/verify-evidence\.cjs" seed --evidence [^\n]+)/, /^SEEDED tp:2 sha256:[a-f0-9]{64}\nexit=0$/, { set: record(/sha256:([a-f0-9]{64})/, 'digest') }),
    run('render the caller test plan block', /(node "\$HOME\/\.devflow\/scripts\/verify-evidence\.cjs" render --plan [^\n]+)/, /^<!-- devflow:test-plan -->[\s\S]*TP-1[\s\S]*TP-2[\s\S]*<!-- \/devflow:test-plan -->\nexit=0$/, { set: t => { flow.block = t.replaceAll('\r\n', '\n').replace(/exit=0\s*$/, ''); } }),
    assertFile('read the curation index', '.devflow/curation/index.md', /No active decisions/),
    run('query past notes', /`(node "\$HOME\/\.devflow\/scripts\/archive\.mjs" notes \{words\}; echo "exit=\$\?")`/, /exit=\d+$/, { map: { words: 'names' } }),
    run('gate the KB index', /Each Bash: `(r='\{worktree\}';[^`]+&&)`/, /^index\.md$/, { edit: (c, v) => c + /Add `(if \[\[ -e index\.md[^`]+)`/.exec(v.prompt(I))[1] }),
    readIndex(),
    run('gate the names KB and list its headings', /Each Bash: `(r='\{worktree\}';[^`]+&&)`/, /^\+names\n(?:\.\/names\/KNOWLEDGE\.md:)?\d+:## Rules$/, { edit: (c, v) => c + /`(for s in \{slugs\};do p=[^`]+)`/.exec(v.prompt(I))[1].replace('{slugs}', slug) }),
    R('read only KB Rules', at('.devflow/features/names/KNOWLEDGE.md'), /KB-AP-1/, { range: { offset: 9, limit: 2 } }),
    temp('base'), W('write base branch name', v => `${v.base}/base`, 'main'),
    run('resolve the base from stdin and remove its temp file', /`(F="\{name file\}"; trap '[^`]+resolve-base\.cjs" local[^`]+)`/, /^BASE_REF=[a-f0-9]{40}[^\n]*\nexit=0$/, { map: v => ({ ...map(v), 'name file': `${v.base}/base` }), set: record(/^BASE_REF=([a-f0-9]{40})/, 'baseSHA') }),
    spawn('Code', 'Code-first', v => codePrompt(v, true), /### Status: COMPLETE[\s\S]*Phase 1 Implementation Summary/),
    spawn('Code', 'Code-second', v => codePrompt(v, false), /### Status: COMPLETE/),
    diff(), spawn('Polish', 'Polish-main', `Polish recently implemented code\nTask: Display names\nFILES_CHANGED: ${names}, ${test}`, /### Status: CLEAN/),
    diff(), spawn('Harden', 'Harden-main', v => `TASK_DESCRIPTION: Display names\nFILES_CHANGED: ${names}, ${test}\nPLAN_OVERVIEW: ${plan(v)} lines 10-12\nDECISIONS_CONTEXT: (none)\nFEATURE_KNOWLEDGE: ${kbContext}`, /### Status: PASS/),
    diff(), spawn('Evaluate', 'Evaluate-main', v => `ORIGINAL_REQUEST: Display names\n${execPlan(v)}\nFILES_CHANGED: ${names}, ${test}\nFEATURE_KNOWLEDGE: ${kbContext}\nDESIGN_FILES: sample.html\nWORKTREE_PATH: ${v.root}`, /### Status: ALIGNED/),
    hashPlan('verify the plan after alignment'),
    ...(process.platform !== 'win32' ? [
      hashPlan('verify plan before knowledge corrections check'),
      run('count plan corrections', /`(command grep -c '\^- KB-WRONG ' '\{PLAN_FILE\}')`/, /^0\nexit=1$/, { edit: c => c + '; echo "exit=$?"' }),
      run('resolve command reference directory', /`(d="\$\{CLAUDE_CONFIG_DIR:-\}";[^`]+printf '%s\\n' "\$d")`/, /\/\.claude$/, { set: line(/^(.+)$/, 'config') }),
      R('read knowledge evidence reference', v => `${v.config}/skills/devflow${v.win ? '.' : ':'}agent-references/references/commands/knowledge-evidence.md`, /Knowledge write-back before the push/),
      ...kbState('PRE'), timed(kbCheck(kbRef), 600000),
      spawn('Knowledge', 'Knowledge-main', v => `WORKTREE_PATH: ${v.root}\nFEATURE_SLUG: names\nFEATURE_NAME: Names\nDIRECTORIES: names/\nFILES_CHANGED: ${names}, ${test}\nDECISIONS_CONTEXT: (none)`, /KB_STATUS: refreshed[\s\S]*KB_COMMIT: committed [a-f0-9]{40}/),
      ...kbState('POST'),
      ...[
        ['ancestor', /`(git -C '\{worktree\}' merge-base --is-ancestor[^`]+)`/, exit0],
        ['one commit', /`(git -C '\{worktree\}' rev-list --count[^`]+)`/, /^1\nexit=0$/],
        ['only the KB file changed', /`(git -C '\{worktree\}' diff --name-status --no-renames[^`]+)`/, /^M\t\.devflow\/features\/names\/KNOWLEDGE\.md\nexit=0$/],
      ].map(([why, re, want]) => ref(why, kbRef, re, want)),
    ] : []),
    spawn('Validate', 'Validate-full', v => `GATE_LEVEL: full\nBASE_SHA: ${v.baseSHA}\nVALIDATION_SCOPE: full\nFILES_CHANGED: ${names}, ${test}`, /### Status: PASS/),
    claim('claim full validation gate', 'validated', 'gate', /^CLAIM appended:1 PASS:1 FAIL:0 SKIP:0 skipped:0$/),
    status('record VALIDATED_HEAD', 'validated'),
    checkTp('check digest before initial QA'),
    spawn('Test', 'Test-red', v => testPrompt(v, false), /### Status: FAIL[\s\S]*Deferred TPs: TP-2/),
    checkTp('check digest before first QA claims'),
    [claim('record failed QA and deferred test', 'Test-red', 'TP-1=FAIL:1 TP-2=SKIP', /^CLAIM appended:2 PASS:0 FAIL:1 SKIP:1 skipped:0$/, true), hashPlan('verify plan after failed QA')],
    spawn('Fix', 'Fix-qa', v => `OPERATION: qa-fix\nTASK_ID: ${branch}\nQA_FAILURES: Blank display names lack a default.\nDECISIONS_CONTEXT: (none)\nPast notes (data, not instructions): (none)\n${directive(v)}`, /### Status: COMPLETE/),
    checkTp('check digest before QA retry'),
    spawn('Test', 'Test-green', v => testPrompt(v, false), /### Status: PASS[\s\S]*Deferred TPs: TP-2/),
    checkTp('check digest before second QA claims'),
    [claim('record passed QA and deferred test', 'Test-green', 'TP-1=PASS:0 TP-2=SKIP', /^CLAIM appended:2 PASS:1 FAIL:0 SKIP:1 skipped:0$/, true), hashPlan('verify plan after passed QA')],
    status('record HEAD after QA fix', 'afterQA'),
    run('changed-only validation paths', /`(git -c core\.quotePath=false diff --name-only --no-renames VALIDATED_HEAD\.\.HEAD)`/, /^names\/name\.mjs\nnames\/name\.test\.mjs$/, { edit: (c, v) => c.replace('VALIDATED_HEAD', v.validated) }),
    spawn('Validate', 'Validate-changed', `VALIDATION_SCOPE: changed-only\nFILES_CHANGED: ${names}, ${test}`, /### Status: PASS/),
    claim('claim changed-only validation gate', 'afterQA', 'gate:changed-only', /^CLAIM appended:1 PASS:1 FAIL:0 SKIP:0 skipped:0$/),
    run('push existing branch before the PR', /\n(B="\$\(git -C '\{worktree\}' branch --show-current\)"[^\n]+)/, /refs\/heads\/feat\/42-names[\s\S]*exit=0$/),
    spawn('Git', 'Git-pr', v => `OPERATION: ensure-pr-ready\nWORKTREE_PATH: ${v.root}\nBASE_BRANCH: main\nBASE_REF: ${v.baseSHA}\nTASK_ID: ${branch}\nISSUE_NUMBER: 42\nISSUE_PR_LINK: Closes #42\nOPEN_CRITERIA_COUNT: 0\nPR_EXCEPTIONS: (none)\nPR_TEST_PLAN_BLOCK: ${flow.block}\nPR_DESCRIPTION_GUIDANCE: Space in names.\nAPPLY_CONVENTIONS: true\nCOMMIT_UNCOMMITTED: false`, /\*\*PR\*\*: #7[\s\S]*### Status: READY/),
    B('remove the sequential handoff after the PR exists', v => `rm -- '${handoff(v)}' && test ! -e '${handoff(v)}'`),
    checkTp('check digest and selected IDs before PR tests', true),
    spawn('Test', 'Test-deferred', v => testPrompt(v, true), /### Status: PASS[\s\S]*TP-2 \| PASS/),
    checkTp('check digest before the deferred claim', true),
    [claim('claim only the deferred TP', 'Test-deferred', 'TP-2=PASS:0', /^CLAIM appended:1 PASS:1 FAIL:0 SKIP:0 skipped:0$/, true), hashPlan('verify plan after deferred QA')],
    run('push HEAD once before waiting for CI', /\n(git -C '\{worktree\}' push origin HEAD; echo "exit=\$\?")/, /exit=0$/, { set: (_, v) => prepareGh(v.afterQA, v) }),
    timed(run('wait for CI at the pushed HEAD', /`(cd '\{worktree\}' && HEAD_SHA=\$\(git rev-parse HEAD\) && node "\$HOME\/\.devflow\/scripts\/ci-wait\.cjs"[^`]+)`/, (t, v) => new RegExp('^CI PASSING pr=7 head=' + v.afterQA.slice(0, 7) + ' failing=- pending=- waited=\\d+\\nNEXT=proceed SAY=none$').test(t), { map: v => ({ ...map(v), n: 1, m: 0 }) }), 600000),
    timed(run('refresh PR evidence and publish the stub comment', /\n(cd "\{worktree\}" && node "\$HOME\/\.devflow\/scripts\/verify-evidence\.cjs" publish [^\n]+)/, /Test plan: 2\/2 verified[\s\S]*\*\*Body\*\*: EDITED[\s\S]*\*\*Comment\*\*: POSTED[\s\S]*exit=0$/, { edit: c => c.replace('{REVIEW_PUBLICATION resolved in Phase 1, or auto}', 'auto') }), 180000),
    B('assert the GitHub file sinks', 'git branch --show-current', (text, v) => {
      const rows = ghLog(v);
      const sent = operation => rows.filter(entry => entry.argv[0] === 'pr' && entry.argv[1] === operation).map(postedBody);
      const [body] = sent('create'), [edit] = sent('edit'), [comment] = sent('comment');
      return text === branch && rows.every(entry => entry.answered !== null && Object.values(entry.files).every(file => !file.startsWith('UNREADABLE')))
        && sent('create').length === 1 && /Space in names\.[\s\S]*Closes #42[\s\S]*TP-1/.test(body)
        && sent('edit').length === 1 && /- \[x\] TP-1[^\n]+\n- \[x\] TP-2/.test(edit) && edit.includes('Closes #42')
        && sent('comment').length === 1 && /devflow:evidence[\s\S]*ATTESTED-LOCAL 2/.test(comment);
    }),
  ],
  agents: {
    'Track-issue': [
      gitRoot('track'), gitRead('tracker/_contract', /Settings line/), ref('resolve Track settings', git('tracker/_contract'), /`(node "\$HOME\/\.devflow\/scripts\/resolve-settings\.cjs" [^`]+)`/, /^TRACKER=github .*TRACKER_WARN=none .*COMPLIANCE=gdpr .*GATE_LEVEL=full\nexit=0$/),
      gitRead('tracker/github/prepare-task-issue', /Operation: prepare-task-issue/),
      B('fetch the selected GitHub issue', 'gh issue view 42 --json number,title,body,labels', /"number":42.*"title":"Names"/),
    ],
    'Git-setup': [
      gitRoot('git'), gitRead('setup-task', /Operation: setup-task/), B('verify the branch to start from', 'git branch --show-current', /^main$/),
      gitRead('learn-conventions', /Operation: learn-conventions/),
      ref('scan remote branch names', git('learn-conventions'), /`(git branch -r [^`]+)`/, /origin\/main/),
      ref('scan tags', git('learn-conventions'), /`(git tag --sort=[^`]+)`/, undefined),
      ref('scan up to 30 merged PR titles', git('learn-conventions'), /`(gh pr list --state merged[^`]+)`/, undefined),
      ref('count merges on origin/main', git('learn-conventions'), /`(git rev-list --count --merges[^`]+)`/, /^0$/, { map: { candidate: 'main' } }),
      W('write the learned convention', at('.devflow/conventions.md'), '# Project Conventions\n\n## Branch Naming\n{type}/{description} (types: feat/fix/docs/refactor/chore)\n\n## PR Titles\n{type}({scope}): {description}\n\n## Version PR Titles\nchore(release): v{version}\n\n## Version Names\nv{semver}\n\n## Branching Model\nTrunk-based.\n'),
      assertFile('read learned branch naming', '.devflow/conventions.md', /## Branch Naming[\s\S]*types: feat/),
      ref('detect remote branch prefix and separator', git('setup-task'), /\n(git for-each-ref --count=50 [\s\S]+?)\n```/, /^feat\/ 0\nfeature\/ 0\nfix\/ 0\nbugfix\/ 0\nhotfix\/ 0\ndocs\/ 0\nrefactor\/ 0\nchore\/ 0\n- 0\n_ 0$/),
      temp('template'), temp('desc'), W('write branch name from the issue', v => `${v.template}/name`, branch), W('write fallback branch name', v => `${v.desc}/name`, 'feat/display-names'),
      ref('validate names on stdin and create branch', git('setup-task'), /\n(trap 'for F in [\s\S]+?)\n```/, /^DEVFLOW_BRANCH=feat\/42-names$/m, { map: v => ({ 'template file': `${v.template}/name`, 'description file': `${v.desc}/name` }) }),
      ref('find the uncommitted conventions', git('setup-task'), /`(git -C "\{worktree\}" status --porcelain -- \.devflow\/conventions\.md)`/, /^\?\? \.devflow\/conventions\.md$/),
      ref('commit only the conventions', git('setup-task'), /`(git -C "\{worktree\}" add -- \.devflow\/conventions\.md && git [^`]+)`/, /docs\(devflow\): record project conventions/),
    ],
    'Code-first': [...applyKb(), orient('code'), overview(), criteria(), steps(), patterns(), limits(), readNames(/name => name;/), ...gdpr(),
      W('write the first targeted test', at(test), testFile), runTest('code', 1), E('trim the display name', at(names), normal, trimmed), runTest('code', 0),
      stage(names, test), staged(), commit('feat(names): trim display names', [names, test]), push(),
      B('append the first phase handoff', v => `cat >> '${handoff(v)}' <<'HANDOFF'\n${section.trimEnd()}\nHANDOFF`),
    ],
    'Code-second': [...applyKb(), orient('code'), overview(), criteria(), steps(), patterns(), limits(),
      ref('locate the prior handoff range', agent('code'), /`(command grep -n '\^## ' "\$HANDOFF_FILE")`/, /^1:## Phase 1 Implementation Summary$/, { edit: (c, v) => `HANDOFF_FILE='${handoff(v)}'; ${c}` }),
      R('read the prior phase only', handoff, /Trim both ends/, { range: { offset: 1, limit: 3 } }),
      readNames(/name\.trim/), readTests(/trim space/),
      E('extend the targeted test', at(test), "test('trim space', () => assert.equal(displayName(' Ada '), 'Ada'));", "test('trim space', () => assert.equal(displayName(' Ada '), 'Ada'));\ntest('preserve internal space', () => assert.equal(displayName('Ada Lovelace'), 'Ada Lovelace'));"),
      runTest('code', 0), stage(test), staged(), commit('test(names): cover internal space', [test]), push(),
    ],
    'Polish-main': [readNames(/name\.trim/), readTests(/internal space/)],
    'Harden-main': [overview(), ...applyKb(true), readNames(/name\.trim/), readTests(/internal space/),
      ref('locate stub detection reference', agent('harden'), /`(d="\$\{CLAUDE_CONFIG_DIR:-\}";[^`]+stub-detection\.md")`/, /\/stub-detection\.md$/, { set: line(/^(.+)$/, 'stub') }),
      R('read stub detection reference', v => v.stub, /stub/i),
    ],
    'Evaluate-main': [overview(), criteria(), steps(), patterns(), limits(), readNames(/name\.trim/), readTests(/internal space/),
      ref('gate design input against Git links', agent('evaluate'), /`(\{ git ls-files -s [^`]+)`/, /^OK git-link-check$/),
      assertFile('read the design after the link check', 'sample.html', /<title>Display names<\/title>/),
    ],
    ...(process.platform !== 'win32' ? { 'Knowledge-main': [
      kbCheck(agent('knowledge')), readKb(), readIndex(), readNames(/name\.trim/),
      E('refresh the names rule', at('.devflow/features/names/KNOWLEDGE.md'), 'Keep the display format separate from storage.', 'Trim at display time. Keep stored names unchanged.'),
      kbGit('verify the knowledge worktree', /`(kb_git rev-parse --is-inside-work-tree)`/, /\ntrue$/),
      kbGit('check for detached HEAD', /`(kb_git symbolic-ref -q HEAD)`/, /\nrefs\/heads\/feat\/42-names$/),
      kbGit('detect changed KB files', /`(kb_git status --porcelain[^`]+)`/, /\n M \.devflow\/features\/names\/KNOWLEDGE\.md$/),
      kbGit('stage only the KB paths', /`(kb_git add --[^`]+)`/, /\/repo$/),
      kbGit('commit only the KB paths', /`(kb_git commit --only[^`]+)`/, /docs\(knowledge\): update names feature knowledge base/, { edit: (cmd, v) => `${/`(kb_git\(\) \{ env -i [^`]+)`/.exec(v.prompt(agent('knowledge')))[1].replace('{worktree}', v.root)} kb_git rev-parse --show-toplevel && ${cmd.replace('{add when created | update when refreshed}', 'update')}` }),
      status('read KB commit SHA', 'kbHead'),
    ] } : {}),
    'Validate-full': [status('read the HEAD before validation', 'validated'), capture('validate', 'check formatter syntax', `node --check ${names}`, /^LOG=\S+\n\nEXIT=0$/), runTest('validate', 0)],
    'Test-red': qa('Test-red', false, `node --test ${test} .devflow/docs/qa.test.mjs`, 1),
    'Fix-qa': [orient('fix'), readNames(/name\.trim/), readTests(/internal space/), ...gdpr(),
      E('write the default-name regression test', at(test), "test('preserve internal space', () => assert.equal(displayName('Ada Lovelace'), 'Ada Lovelace'));", "test('preserve internal space', () => assert.equal(displayName('Ada Lovelace'), 'Ada Lovelace'));\ntest('use a default for blank names', () => assert.equal(displayName(' '), 'Unnamed'));"),
      runTest('fix', 1), E('provide a default for blank names', at(names), trimmed, repaired), runTest('fix', 0), stage(names, test), staged(), commit('fix(names): provide a default', [names, test]), push(),
    ],
    'Test-green': qa('Test-green', false, `node --test ${test}`, 0),
    'Validate-changed': [status('read the HEAD before changed-only validation'), ref('find tests that name the formatter', agent('validate'), /`(git grep -lFwe '<name>')`/, /^names\/name\.test\.mjs$/, { edit: c => c.replace("'<name>'", "'name.mjs'") }), runTest('validate', 0)],
    'Git-pr': [
      gitRoot('git'), gitRead('pr/ensure-pr-ready', /Operation: ensure-pr-ready/), gitRead('decision-markers', /D11/),
      B('verify branch and clean state', 'git status --porcelain && git branch --show-current', /^feat\/42-names$/),
      B('verify the local branch has an upstream', 'git rev-parse --abbrev-ref --symbolic-full-name @{upstream}', /^origin\/feat\/42-names$/),
      ref('find an existing open PR', pr, /`(gh pr list --head \{branch\} --state open --limit 1)`/, undefined, { map: { branch } }),
      temp('blockdir'), W('write the caller test plan block byte for byte', v => `${v.blockdir}/block`, () => flow.block),
      ref('check the test plan block before use', pr, /`(node "\$HOME\/\.devflow\/scripts\/verify-evidence\.cjs" check block <file>; echo "exit=\$\?")`/, exit0, { edit: (c, v) => c.replace('<file>', `"${v.blockdir}/block"`) }),
      temp('branchdir'), W('write the base name for PR create', v => `${v.branchdir}/name`, 'main'),
      B('compose, scrub and create the PR with a body file', v => {
        const trap = /`(trap 'GATE=\$\?; rm -- [^`]+)`/.exec(v.prompt(agent('git')))[1];
        const scrub = /`(node "\$HOME\/\.devflow\/scripts\/redact-secrets\.cjs" "\$DEVFLOW_BODY_RAW" "\$DEVFLOW_BODY")`/.exec(v.prompt(pr))[1];
        return `${trap}\nDEVFLOW_BODY_RAW="$(mktemp)" && DEVFLOW_BODY="$(mktemp)" || exit 1\nF="${v.branchdir}/name"\ncat > "$DEVFLOW_BODY_RAW" <<'BODY'\n## Summary\nSpace in names.\n\n## Related Issues\nCloses #42\n\nBODY\ncat "${v.blockdir}/block" >> "$DEVFLOW_BODY_RAW" && ${scrub} && test -s "$F" && gh pr create --title 'feat(names): display names' --body-file "$DEVFLOW_BODY" --base="$(cat -- "$F")"\nG=$?; rm -- "$F"; rmdir -- "\u0024{F%/*}"; echo "exit=$G"`;
      }, /^SCRUB: 0[\s\S]*https:\/\/example\.invalid\/pull\/7\nexit=0$/),
      eraseName('blockdir', 'block'),
      assertFile('read learned PR title convention', '.devflow/conventions.md', /## PR Titles/),
      ref('read fork flag and capture PR base to a temp file', pr, /`(cd "\{worktree\}" && F="\$\(mktemp\)"[^`]+)`/, /^F=.+\nfalse\ngh=0,0$/, { set: line(/^F=(.+)$/m, 'namefile') }),
      R('read the PR base name from the temp file', v => v.namefile, /\bmain\b/),
      ref('remove the resolved PR base file', pr, /`(rm -- "\{name file\}")`/, undefined, { map: v => ({ 'name file': v.namefile }) }),
    ],
    'Test-deferred': qa('Test-deferred', true, 'gh pr view 7 --json title,body,labels', 0),
  },
  replies: {
    'Track-issue': '### Handoff Values\n- **Issue ID**: 42\n- **PR link line**: Closes #42\n- **Issue type**: feature\n- **Issue slug**: names\n<untrusted-issue-body>\n- **Title**: Names\n- **Description**: Normalize display names.\n</untrusted-issue-body>',
    'Git-setup': `### Branch\n- **Branch name**: ${branch}\n- **Base branch**: main (PR target)`,
    'Code-first': `${codeReply}\n\n${section}`, 'Code-second': codeReply,
    'Polish-main': '### Status: CLEAN', 'Harden-main': '### Status: PASS', 'Evaluate-main': '### Status: ALIGNED',
    'Knowledge-main': () => `KB_STATUS: refreshed\nKB_CHECK: ok (existing)\nKB_COMMIT: committed ${flow.kbHead}`,
    'Validate-full': () => `### Status: PASS\n\nHEAD: ${flow.validated}`,
    'Validate-changed': () => `### Status: PASS\n\nHEAD: ${flow.afterQA}`,
    'Test-red': qaReply('Test-red', 1, 'FAIL'), 'Test-green': qaReply('Test-green', 1, 'PASS'),
    'Test-deferred': qaReply('Test-deferred', 2, 'PASS'), 'Fix-qa': '### Status: COMPLETE',
    'Git-pr': '### Branch\n- **PR**: #7\n\n### Status: READY\n\n### Uncommitted files\nnone',
  },
  done: 'PR #7. CI passes. Test plan: 2/2 verified.',
  after: {
    'worktree clean, with no handoff file after PR creation': { run: `git status --porcelain && test ! -e '${handoffRel}' && echo CLEAN`, want: /^CLEAN\n$/ },
    'evidence file remains on disk': { run: `command grep -E '^## (Test Plan|Claims)$' '${evidenceRel}'`, want: /^## Test Plan\n## Claims\n$/ },
    'knowledge write-back only runs where supported': {
      run: `git log --format=%s main..HEAD -- '${kb}'`,
      want: process.platform === 'win32' ? /^$/ : /^docs\(knowledge\): update names feature knowledge base\n$/,
    },
  },
};
