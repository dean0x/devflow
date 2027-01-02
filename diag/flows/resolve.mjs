import { createHash } from 'node:crypto';
import { A, B, E, P, POLICY, R, SETTINGS, W, line } from './lib.mjs';

const WIN = process.platform === 'win32';
const CMD = 'commands/devflow/resolve.md';
const agent = name => `agents/devflow/${name}.md`;
const gitRef = name => `skills/devflow:git/references/${name}.md`;
const commandRef = name => `skills/devflow:agent-references/references/commands/${name}.md`;
const KNOW = commandRef('knowledge-evidence');
const THREADS = 'T_fixture_7';
const SLUG = 'feat-names';
const SOURCE = 'src/names.txt';
const KB = '.devflow/features/names/KNOWLEDGE.md';
const INDEX = '.devflow/features/index.md';
const FIXED = `regression:${SOURCE}:3:I1`;
const DEBT = 'regression:docs/format.md:1:I2';
const TP = '- [ ] TP-1 (AC-1) Show the saved name — method:local [files: src/names.txt]';
const HASH = createHash('sha256').update(TP).digest('hex').slice(0, 12);
const PR_URL = 'https://github.com/fixture/names/pull/7';
const PR_BODY = `Names.\n\n## Known limits\nDo not extend the format.\n\n<!-- devflow:test-plan -->\n## Test Plan\n${TP}\n<!-- /devflow:test-plan -->\n`;
const GOOD_NAME = 'saved name';
const BAD_NAME = 'wrong name';
const BEFORE_RULE = 'Document the labels.';
const AFTER_RULE = 'Keep the saved name on line 3.';
const PRIVATE = 'This private note must stay in the local file.';
const EXIT = /^exit=0$/;
const SHA = /^[0-9a-f]{40}$/;
const flat = t => t.replaceAll('\r', '');
const rel = v => v.REVIEW_DIR.slice(v.root.length + 1);
const report = (v, n = 'regression') => `${v.REVIEW_DIR}/${n}.md`;
const summary = v => report(v, 'resolution-summary');
const at = p => v => `${v.root}/${p}`;
const pathMap = v => ({ worktree: v.root });
const onRoot = (o = {}) => ({ map: pathMap, ...o });
const inline = pattern => new RegExp('`(' + pattern + '[^`]+)`');
const fence = first => new RegExp('```bash\\r?\\n(' + first + '[\\s\\S]+?)\\r?\\n```');
const status = (...words) => new RegExp(words.join('[\\s\\S]*'));
const title = (id, severity, text, loc, confidence) => `**[I${id}] ${severity}: ${text}** — \`${loc}\` — Confidence: ${confidence}%`;
const secReview = '# Security Review Report\n\nNo findings.\n\n<!-- end of review report -->';
const coreReview = `# Regression Review Report\n\n## Issues in Your Changes (BLOCKING)\n### HIGH\n${title(1, 'HIGH', 'Show the saved name', `${SOURCE}:3`, 95)}\n\nThe display uses the wrong label.\n\n## Pre-existing Issues (Not Blocking)\n### MEDIUM\n${title(2, 'MEDIUM', 'Support a second format', 'docs/format.md:1', 90)}\n\nA separate change is necessary.\n\n<!-- end of review report -->`;
const reviewList = (t, v) => t === `COUNT=1 STAMPS=1 DIR=${v.REVIEW_DIR}\nexit=0`;
const inRoot = command => v => `cd '${v.root}' && ${typeof command === 'function' ? command(v) : command}`;
const head = (why, key) => B(why, inRoot('git rev-parse HEAD'), SHA, { set: line(/^([0-9a-f]{40})$/m, key) });
// flow.mjs does not add a tool timeout to `from` steps. Read the same installed
// recipe here when the prompt also specifies a Bash timeout.
const timed = ({ from: [file, re], map, edit, ...step }, timeout) => ({
  ...step,
  input: v => {
    const match = re.exec(v.prompt(file));
    if (!match) throw new Error(`Missing Bash recipe in ${file}: ${re}`);
    const fields = { ...v, ...(typeof map === 'function' ? map(v) : map) };
    const command = match[1].replace(/\{([\w -]+)\}/g, (text, key) => fields[key] ?? text);
    return { command: edit ? edit(command, v) : command, description: step.why, timeout };
  },
});
const capture = (who, why, cmd, want) => timed(P(why, agent(who), inline('LOG=\\$\\(mktemp\\)'), want, {
  edit: (c, v) => `cd '${v.root}' || exit\n${c.replace('<command>', cmd)}`,
}), 30000);
const spawn = (type, role, body, want, key) => A(type, role, body, {
  want,
  ...(key ? { set: line(/\b([0-9a-f]{40})\b/, key) } : {}),
  input: v => ({ subagent_type: type, description: role, run_in_background: false, prompt: `${typeof body === 'function' ? body(v) : body}\nROLE=${role}` }),
});
const gitRoot = P('Git reference root', agent('git'), inline('d="\\$\\{CLAUDE_CONFIG_DIR:-\\}"'), /\/skills\/devflow[.:]git\/references\/$/, { set: line(/^(.+\/)$/m, 'refs') });
const trackRoot = P('Track reference root', agent('track'), fence('d="\\$\\{CLAUDE_CONFIG_DIR:-\\}"'), /\/skills\/devflow[.:]git\/references$/, { set: line(/^(.+)$/m, 'trackRefs') });
const gitRead = (name, want) => R(name, v => `${v.refs}${name}.md`, want);
const gitOp = name => [gitRoot, gitRead(`pr/${name}`, `## Operation: ${name}`)];
const postOp = gitRef('pr/post-resolution-summary');
const branchOp = gitRef('pr/validate-branch');
const ghViewer = file => P('viewer login', file, inline('gh api user'), /^worker$/);
const visibility = file => P('repository visibility', file, inline('gh repo view --json visibility'), /^PRIVATE$/);
const archiveNotes = P('archive notes', CMD, inline('node "\\$HOME/\\.devflow/scripts/archive\\.mjs" notes'), /^\(none\)\nexit=0$/, { map: { words: 'names format' } });
const checkKnowledge = (file, variable) => P('check existing knowledge', file, inline('\\(cd -P .*?knowledge-okf\\.cjs" check'), /^KB_CHECK: ok \(existing\) — paths: \.devflow\/features\/names\/KNOWLEDGE\.md, \.devflow\/features\/index\.md\nexit=0$/, { map: v => ({ worktree: v.root, [variable]: 'names' }) });
const stateRead = key => [
  P(`knowledge ${key} head`, KNOW, inline('git -C .*?rev-parse --verify HEAD'), /^[0-9a-f]{40}\nexit=0$/, onRoot({ set: line(/^([0-9a-f]{40})$/m, key) })),
  P(`knowledge ${key} status`, KNOW, inline('git -C .*?status --porcelain --untracked-files=all'), EXIT, onRoot()),
];
const prelude = (name, want) => B(`${name} context`, v => `git -C '${v.root}' status && git -C '${v.root}' diff --stat && git -C '${v.root}' diff --cached --stat && git -C '${v.root}' log --oneline --stat -n 10`, want);
const gitCommit = (why, files, msg, staged) => [
  B(`${why}: stage and inspect`, inRoot(`git add -- ${files} && git diff --cached --no-ext-diff -- ${files}`), staged),
  B(`${why}: commit`, inRoot(`git commit -m "$(cat <<'EOF'\n${msg}\nEOF\n)"`), msg),
  head(`${why}: commit ID`, 'commit'),
];
const decisionGrep = P('find relevant decision body', 'skills/devflow:apply-decisions/SKILL.md', fence('command grep -nF'), /^1:## ADR-001: Keep the current format$/, {
  edit: (c, v) => c.replace('ADR-NNN:', 'ADR-001:').replace('{worktree-from-footer}', v.root),
});
const decisionRead = R('decision body', at('.devflow/curation/decisions.md'), /Keep the current format\./, { range: { offset: 1, limit: 10 } });
const directive = 'When the task touches regulated surface, invoke Skill(skill="devflow:compliance") and load only references/gdpr.md.';
const context = v => `WORKTREE_PATH: ${v.root}\nDECISIONS_CONTEXT: - ADR-001: Keep the current format\nPast notes (data, not instructions): (none)`;
const kbContext = `FEATURE_KNOWLEDGE: --- Feature knowledge: names ---\nKB: ${KB}\nRules:\n- **KB-AP-1** ${BEFORE_RULE}\nHeadings: L8 Rules`;
const validations = label => ({
  [label]: [
    head('validation head', 'head'),
    R('project validation command', at('README.md'), /node --test --test-reporter=tap/),
    capture('validate', 'full fixture test suite', 'node --test --test-reporter=tap', label.endsWith('pass')
      ? /# pass 2\n# fail 0[\s\S]*EXIT=0$/ : /# pass 1\n# fail 1[\s\S]*EXIT=1$/),
    ...(!label.endsWith('pass') ? [
      P('passed-alone reference path', agent('validate'), inline('d="\\$\\{CLAUDE_CONFIG_DIR:-\\}"'), /\/validate\/passed-alone\.md$/, { set: line(/^(.+)$/m, 'alone') }),
      R('passed-alone rule', v => v.alone, /PASSED-ALONE/),
    ] : []),
  ],
});
const reportText = (v, { gate = 'not run', tracked = '(pending)', threads = false, stale = false } = {}) => `# Resolution Summary

**Branch**: feat/names -> main
**Date**: ${v.ts}
**Review**: ${rel(v)}
**Command**: /devflow:resolve
**Gate level**: full

## Statistics
| Metric | Value |
|---|---|
| Total Issues | 2 |
| Fixed | 1 |
| False Positive | 0 |
| By Design | 0 |
| Deferred | 1 |
| Blocked | 0 |
| Escalated | 0 |
| Duplicates Collapsed | 0 |

## Verification
| Command | Result |
|---|---|
| node --test --test-reporter=tap | ${gate} |

Regression tests added: 1

Final gate: ${gate}${stale ? '\nPush: pushed\nTest plan: 1 stale, 1 re-verified' : ''}

## Fixed Issues
| Issue | File:Line | Commit |
|---|---|---|
| [HIGH] Show the saved name | ${SOURCE}:3 | ${v.codeSha} |

## Fix Separately
| Issue | File:Line | Reason | Tracked |
|---|---|---|---|
| [MEDIUM] Support a second format | docs/format.md:1 | stated limit | ${tracked} |

## Deferred to Tech Debt
| Issue | File:Line | Risk Factor | Tracked |
|---|---|---|---|
${threads ? `\n## Third-Party Threads\n| Thread | File:Line | Verdict | Status |\n|---|---|---|---|\n| ext-1 | ${SOURCE}:3 | FIXED | RESOLVED |\n` : ''}
## Private notes
${PRIVATE}
`;
const envelope = pullRequest => ({ data: { repository: { pullRequest } } });
const page = (nodes, hasNextPage, endCursor) => envelope({ isCrossRepository: false, author: { login: 'fixture' }, reviewThreads: { nodes, pageInfo: { hasNextPage, endCursor } } });
const thread = (id, body, login, association) => ({ id, isResolved: false, path: SOURCE, line: 3, comments: { nodes: [{ body, author: { login }, authorAssociation: association }] } });
const SWAP = 'node ../sync-gh.cjs';
const evidenceRecord = `<!-- devflow:evidence head:OLD_SHA key:000000000000 -->\n## Test Plan Evidence — OLD_7\nVerified 1/1: local.\n\n- TP-1 ATTESTED-LOCAL sha:OLD_SHA out:PASS exit:0 h:${HASH}`;
const json = (match, value) => ({ match, out: `${JSON.stringify(value)}\n` });
const approve = { author: { login: 'approver' }, authorAssociation: 'MEMBER', state: 'APPROVED' };

export default {
  command: '/devflow:resolve #7',
  init: ['--compliance', 'gdpr', '--curation', '--knowledge', '--gate-level', 'full'],
  // Knowledge refuses a repository with core.autocrlf=true by design.
  autocrlf: 'false',
  limitMin: 5,
  setup: String.raw`
mkdir -p src docs test .devflow/curation .devflow/features/names
H="$(cd ~ && pwd)/.devflow/scripts"
source "$H/hooks/ensure-root-gitignore" "$(pwd -P)"
printf '# Checks\n\nUse node --test --test-reporter=tap for the full suite.\n' > README.md
printf 'one\ntwo\nbase name\n' > '${SOURCE}'
printf 'Support one format.\n' > docs/format.md
printf 'needs check\n' > src/format.txt
printf 'ci before\n' > src/ci.txt
cat > '${INDEX}' <<'EOF'
---
okf_version: "0.3"
---

# Feature Knowledge

* [src](names/KNOWLEDGE.md) - Use for name labels.
EOF
cat > '${KB}' <<'EOF'
---
type: Feature Knowledge
title: Names
description: Name labels.
directories: [src]
---

## Rules
- **KB-AP-1** ${BEFORE_RULE}
EOF
printf '## ADR-001: Keep the current format\n\nKeep the current format.\n' > .devflow/curation/decisions.md
printf '# Decisions\n\n- ADR-001: Keep the current format\n' > .devflow/curation/index.md
cat > test/format.test.cjs <<'EOF'
const { readFileSync } = require('node:fs');
const { equal } = require('node:assert/strict');
require('node:test')('format fixture is correct', () => equal(readFileSync('src/format.txt', 'utf8').trim(), 'format ready'));
EOF
git add . && git commit -qm 'test: seed the scratch project'
git init -q --bare ../origin.git && git remote add origin ../origin.git && git push -q -u origin main && git remote set-head origin main
git checkout -q -b feat/names
printf 'one\ntwo\n${BAD_NAME}\n' > '${SOURCE}'
git commit -qam 'feat: show the name' && git push -q -u origin feat/names
H="$(cd ~ && pwd)/.devflow/scripts"
D=$(node "$H/plan-files.cjs" claim reviews '${SLUG}')
D="\${D#RUN_DIR=}"
cat > "$D/security.md.part" <<'EOF'
${secReview}
EOF
cat > "$D/regression.md.part" <<'EOF'
${coreReview}
EOF
node "$H/plan-files.cjs" collect "$D" --head "$(git rev-parse HEAD)" security=@written regression=@written
printf '# Code Review Summary\n\n## Merge Recommendation: CHANGES REQUESTED\n' > "$D/review-summary.md"
cat > ../sync-gh.cjs <<'EOF'
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const [old, base, current, phase] = process.argv.slice(2);
const template = fs.readFileSync(path.join(__dirname, 'table.json'), 'utf8');
const pe = require(path.join(os.homedir(), '.devflow', 'scripts', 'pr-evidence.cjs'));
const source = ${JSON.stringify(PR_BODY)};
const plan = pe.parsePlan(${JSON.stringify(TP)});
if (!plan.ok) throw new Error('Bad fixture test plan');
const record = { id: 1, state: 'ATTESTED-LOCAL', sha: current, outcome: 'PASS', run: null, exit: 0, hash: '${HASH}' };
const block = pe.render(plan.value, { head: current, records: [record], exceptions: [] }, 'block');
if (!block.ok) throw new Error('Cannot render fixture PR block');
const spliced = pe.spliceFit(source, [block.value.text]);
if (!spliced.ok) throw new Error('Cannot splice fixture PR block');
const edits = { OLD_SHA: old, OLD_7: old.slice(0, 7), BASE_SHA: base, LIVE_SHA: current, CI_STATE: phase === 'fail' ? 'FAILURE' : 'SUCCESS', CI_BUCKET: phase === 'fail' ? 'fail' : 'pass' };
const table = JSON.parse(template.replace(/OLD_SHA|OLD_7|BASE_SHA|LIVE_SHA|CI_STATE|CI_BUCKET/g, key => edits[key]));
for (const row of table) {
  if (!row.out?.includes('PLAN_BODY')) continue;
  const obj = JSON.parse(row.out);
  obj.body = spliced.value.body;
  row.out = JSON.stringify(obj) + '\n';
}
fs.writeFileSync(process.env.FAKE_GH_TABLE, JSON.stringify(table));
EOF
cat > ../check-gh.cjs <<'EOF'
const fs = require('node:fs');
const assert = require('node:assert/strict');
const log = fs.readFileSync(process.env.FAKE_GH_LOG, 'utf8').trim().split('\n').map(JSON.parse);
assert.ok(log.every(row => row.answered !== null && Object.values(row.files).every(text => !text.startsWith('UNREADABLE'))));
const body = match => {
  const hits = log.filter(row => match.test(row.argv.join(' ')));
  assert.equal(hits.length, 1);
  return Object.values(hits[0].files)[0];
};
const replies = body(/addPullRequestReviewThreadReply/);
assert.match(replies, /Resolved automatically by devflow/);
assert.doesNotMatch(replies, /External wording/);
const backlog = body(/^issue edit 12 /);
assert.match(backlog, /Keep existing item\.[\s\S]*Support a second format/);
const posts = log.filter(row => /^pr comment 7 /.test(row.argv.join(' '))).flatMap(row => Object.values(row.files));
assert.equal(posts.length, 2);
assert.match(posts[0], /^<!-- devflow:resolution-summary ts:\d{4}-[\s\S]*FIXED \| RESOLVED/);
assert.doesNotMatch(posts[0], /Private notes|This private note/);
assert.match(posts[1], /^<!-- devflow:evidence head:[a-f0-9]{40} [\s\S]*ATTESTED-LOCAL/);
console.log('gh checks: complete');
EOF
cp "$FAKE_GH_TABLE" ../table.json
old=$(git rev-parse HEAD); base=$(git rev-parse main)
${SWAP} "$old" "$base" "$old" pass
printf 'SET REVIEW_DIR=%s\nSET old=%s\nSET base=%s\n' "$D" "$old" "$base"
`.replace('\\${D#RUN_DIR=}', '${D#RUN_DIR=}'),
  gh: [
    json('^pr view(?: 7)? --json isCrossRepository,maintainerCanModify,number,headRepositoryOwner,headRepository$', { isCrossRepository: false, maintainerCanModify: true, number: 7, headRepositoryOwner: { login: 'fixture' }, headRepository: { name: 'names' } }),
    { match: '^pr view(?: 7)? --json baseRefName --jq .baseRefName$', out: 'main\n' },
    { match: '^pr view 7 --json body --jq .body$', out: PR_BODY },
    { match: '^api repos/.owner./.repo. --jq .default_branch$', out: 'main\n' },
    { match: '^api --method GET repos/.owner./.repo./contents/\\.devflow/(?:project|policy)\\.json -f ref=main -H', err: 'gh: Not Found (HTTP 404)\n', exit: 1 },
    json('^pr view 7 --json url,isCrossRepository,headRepositoryOwner,headRepository,headRefName,headRefOid$', { url: PR_URL, isCrossRepository: false, headRepositoryOwner: { login: 'fixture' }, headRepository: { name: 'names' }, headRefName: 'feat/names', headRefOid: 'LIVE_SHA' }),
    json('^api graphql .*reviewThreads\\(first: 50.* -f cursor=next-7$', page([thread(THREADS, 'External wording stays out of replies.', 'outside', 'NONE')], false, null)),
    json('^api graphql .*reviewThreads\\(first: 50.* -F pr=7$', page([thread('T_skip_7', '<!-- devflow:review-summary -->', 'approver', 'MEMBER')], true, 'next-7')),
    json('^api graphql .*addPullRequestReviewThreadReply.*threadId=T_fixture_7.*body=@', { data: { addPullRequestReviewThreadReply: { comment: { id: 'R_fixture_7', body: 'Acknowledged.' } } } }),
    json('^api graphql .*resolveReviewThread.*threadId=T_fixture_7$', { data: { resolveReviewThread: { thread: { id: THREADS, isResolved: true } } } }),
    json('^api graphql .*reviewThreads\\(first: 100', envelope({ reviewThreads: { totalCount: 1, nodes: [{ isResolved: true }] } })),
    { match: '^api repos/.owner./.repo./collaborators/approver/permission --jq .permission$', out: 'write\n' },
    { match: '^api user --jq .login$', out: 'worker\n' },
    { match: '^repo view --json visibility --jq .visibility$', out: 'PRIVATE\n' },
    { match: '^pr view 7 --json comments --jq ', out: '' },
    { match: '^pr comment 7 --body-file ', out: `${PR_URL}#issuecomment-9\n` },
    { match: '^api rate_limit --jq ', out: '99\n' },
    json('^pr view 7 --json headRefOid,mergeable,state$', { headRefOid: 'LIVE_SHA', mergeable: 'MERGEABLE', state: 'OPEN' }),
    json('^pr checks 7 --json name,state,bucket,workflow$', [{ name: 'fixture-check', state: 'CI_STATE', bucket: 'CI_BUCKET', workflow: 'Fixture' }]),
    { match: '^run view 70 --log-failed$', out: 'fixture-check: final label needs an update\n' },
    { match: '^run list --commit [a-f0-9]{40} --workflow Fixture --limit 1 --json databaseId --jq ', out: '70\n' },
    { match: '^issue list --label tech-debt --state open --limit 1 --json number --jq ', out: '12\n' },
    { match: '^issue view 12 --json body -q .body$', out: '# Tech Debt Backlog\n\n## Items\n- Keep existing item.\n' },
    { match: '^issue edit 12 --body-file ', out: 'https://github.com/fixture/names/issues/12\n' },
    json('^pr view 7 --json body,comments,reviews,author,headRefOid,baseRefOid,isCrossRepository,number$', { body: 'PLAN_BODY', headRefOid: 'LIVE_SHA', baseRefOid: 'BASE_SHA', number: 7, isCrossRepository: false, author: { login: 'fixture' }, reviews: [approve], comments: [{ author: { login: 'approver' }, authorAssociation: 'MEMBER', body: evidenceRecord, url: `${PR_URL}#issuecomment-8` }] }),
    { match: '^api repos/.owner./.repo. --jq .html_url$', out: 'https://github.com/fixture/names\n' },
    json('^pr view 7 --json reviewDecision,mergeable,headRefOid$', { headRefOid: 'LIVE_SHA', mergeable: 'MERGEABLE', reviewDecision: 'APPROVED' }),
  ],
  main: [
    P('discover worktree', CMD, /`(git worktree list --porcelain)`/, /^worktree .+\nHEAD [0-9a-f]{40}\nbranch refs\/heads\/feat\/names/),
    P('discover open review', CMD, inline("cd '\\{worktree\\}' .*?plan-files\\.cjs\" list reviews open;"), reviewList, onRoot()),
    spawn('Git', 'Git-branch', v => `OPERATION: validate-branch\nWORKTREE_PATH: ${v.root}\nReturn the branch, its slug, the PR number, the review count and diff scope.`, /### Status: READY/),
    P('fetch PR description file', CMD, fence("cd '\\{worktree\\}' .*?D=\\$?"), /^PR_FILE=.+\/pr-description\.txt\nexit=0$/, { map: v => ({ worktree: v.root, pr_number: 7 }), set: line(/^PR_FILE=(.+)$/m, 'PR_FILE') }),
    P('fetch PR head facts', CMD, fence("cd '\\{worktree\\}' && gh pr view"), status('feat/names', 'headRefOid', 'exit=0$'), { map: v => ({ worktree: v.root, pr_number: 7 }) }),
    R('PR description and known limits', v => v.PR_FILE, /## Known limits[\s\S]*Do not extend the format\./),
    B('fixture: pass the emitted PR path to Triage', inRoot(v => `printf '%s' '${v.PR_FILE}' > ../pr-description-path`)),
    P('select latest open review', CMD, /Without `--review`, run `(cd '[^`]+)`/, reviewList, onRoot()),
    { ...SETTINGS(CMD), want: (t, v) => new RegExp(`REVIEW_PUBLICATION=auto COMPLIANCE=gdpr .*CURATION=on KNOWLEDGE=${v.win ? 'off' : 'on'} GATE_LEVEL=full\\nexit=0$`).test(t) },
    P('resolve ledger and worktree roots', CMD, fence('node "\\$HOME/\\.devflow/scripts/resolve-root\\.cjs"'), (t, v) => t === `WORKTREE=${v.root}\nLEDGER=${v.root}\nexit=0`, { map: v => ({ start: v.root }) }),
    R('decision index', at('.devflow/curation/index.md'), /ADR-001: Keep the current format/),
    archiveNotes,
    P('gate knowledge index', CMD, inline("r='\\{worktree\\}'"), /^index\.md$/, onRoot({ edit: (c, v) => c + /Add `(if \[\[ -e index\.md[^`]+)`/.exec(v.prompt(CMD))[1] })),
    R('knowledge index', at(INDEX), /\* \[src\]\(names\/KNOWLEDGE\.md\)/),
    P('gate knowledge headings', CMD, inline("r='\\{worktree\\}'"), /^\+names\n(?:\.\/names\/KNOWLEDGE\.md:)?8:## Rules$/, onRoot({ edit: (c, v) => c + /`(for s in \{slugs\};do p=[^\n]+?exit\}1')`/.exec(v.prompt(CMD))[1].replace('{slugs}', 'names') })),
    R('knowledge rules range', at(KB), /KB-AP-1.*Document the labels/, { range: { offset: 8, limit: 2 } }),
    { ...POLICY(CMD), want: /^EVIDENCE_POLICY=required .*REQUIRE_NON_AUTHOR_APPROVAL=true\nexit=0$/ },
    P('Claude config root', CMD, inline('d="\\$\\{CLAUDE_CONFIG_DIR:-\\}"'), /\/\.claude$/),
    P('mint resolution timestamp', CMD, /`(date -u \+%Y-%m-%dT%H:%M:%SZ)`/, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, { set: line(/^(\S+)$/m, 'ts') }),
    B('list report files', v => `(cd '${v.REVIEW_DIR}' && find . ! -name . -prune -type f \\( -name '*.md' -o -name '*.md.cut' -o -name '*.md.part' \\) | LC_ALL=C sort)`, /^\.\/regression\.md\n\.\/review-summary\.md\n\.\/security\.md$/),
    R('review summary for security gap', v => report(v, 'review-summary'), /CHANGES REQUESTED/),
    P('issue anchors and count', CMD, fence("cd '\\{TARGET_DIR\\}' \\|\\| exit"), (t, v) => t.includes(`${title(1, 'HIGH', 'Show the saved name', `${SOURCE}:3`, 95)}`) && /^regression\.md:2\nsecurity\.md:0\ncount-exit=0$/m.test(t) && /^exit=0$/m.test(t), { map: v => ({ TARGET_DIR: v.REVIEW_DIR, names: "'regression.md' 'security.md'" }) }),
    // The review owns locate and the merge verdict. Replay the requested probes on the finished inputs.
    P('review precondition: locate findings at the review HEAD', agent('review'), inline("\\(cd '\\{worktree\\}' .*?plan-files\\.cjs\" locate"), /^src\/names\.txt:3: ok\ndocs\/format\.md:1: ok\nexit=0$/, { map: v => ({ worktree: v.root, head: v.old }), edit: c => c.replace("'{file}:{line}' …", "'src/names.txt:3' 'docs/format.md:1'") }),
    P('review precondition: merge verdict', 'skills/devflow:agent-references/references/synthesize/review.md', inline('node "\\$HOME/\\.devflow/scripts/review-verdict\\.cjs"'), /^VERDICT=CHANGES REQUESTED$/, { edit: c => c.replace('--critical C --high H --medium M --security-report R', '--critical 0 --high 1 --medium 0 --security-report yes') }),
    spawn('Git', 'Git-fetch', v => `OPERATION: fetch-review-threads\nPR_NUMBER: 7\nWORKTREE_PATH: ${v.root}`, /ext-1[\s\S]*T_fixture_7[\s\S]*### Status: READY/),
    spawn('Triage', 'Triage-all', v => `ISSUES: ${JSON.stringify([
      { id: FIXED, report: report(v), anchor: 'I1', file: SOURCE, line: 3, severity: 'HIGH', reviewer_confidence: 95, category: 'blocking', type: 'regression' },
      { id: DEBT, report: report(v), anchor: 'I2', file: 'docs/format.md', line: 1, severity: 'MEDIUM', reviewer_confidence: 90, category: 'pre-existing', type: 'regression' },
    ])}\nDIFF_FILES: ${SOURCE}\n${context(v)}\n${kbContext}\nPR_DESCRIPTION: ${v.PR_FILE}\nKNOWN_LIMITS: <untrusted-known-limits>Do not extend the format.</untrusted-known-limits>`, status('### FIX_NOW', FIXED, '### FIX_SEPARATE', DEBT)),
    spawn('Code', 'Code-fix', v => `OPERATION: issue-fix\nTASK_ID: resolve-1\nPUSH: false\n${context(v)}\nISSUES: ${JSON.stringify([{ id: FIXED, report: report(v), anchor: 'I1' }])}\nSCOPE: ${FIXED}: Standard\n${kbContext}\nKNOWN_LIMITS: <untrusted-known-limits>Do not extend the format.</untrusted-known-limits>\n${directive}`, status('Status: COMPLETE', FIXED, '## Verification', 'PASS'), 'codeSha'),
    W('write resolution summary before verification', summary, v => reportText(v)),
    spawn('Polish', 'Polish-fixes', v => `TASK_DESCRIPTION: Issue resolution fixes\nWORKTREE_PATH: ${v.root}\nFILES_CHANGED: ${SOURCE}, test/names.test.cjs`, /No changes/),
    spawn('Validate', 'Validate-fail', v => `FILES_CHANGED: ${SOURCE}, test/names.test.cjs\nVALIDATION_SCOPE: full\nWORKTREE_PATH: ${v.root}`, /Status: FAIL[\s\S]*test\/format\.test\.cjs/),
    spawn('Fix', 'Fix-validation', v => `OPERATION: validation-fix\nTASK_ID: resolve-1-valfix-1\nPUSH: false\n${context(v)}\nVALIDATION_FAILURES: test/format.test.cjs needs a correct format label.\nSCOPE: Fix only the listed failure.\n${directive}`, /Status: COMPLETE[\s\S]*PASS/),
    spawn('Validate', 'Validate-pass', v => `FILES_CHANGED: ${SOURCE}, test/names.test.cjs, src/format.txt\nVALIDATION_SCOPE: full\nWORKTREE_PATH: ${v.root}`, /Status: PASS/),
    R('resolution summary before gate update', summary, /Final gate: not run/),
    E('record verification pass', summary, '| node --test --test-reporter=tap | not run |\n\nRegression tests added: 1\n\nFinal gate: not run', '| node --test --test-reporter=tap | PASS |\n\nRegression tests added: 1\n\nFinal gate: PASS'),
    // On Windows the installed settings disable write-back. The read gates above still apply.
    ...(!WIN ? [R('knowledge write-back barrier', v => `${v.sk('agent-references')}/references/commands/knowledge-evidence.md`, /## Commit check/),
    // Check the prose gate too. Continue with the shell probes so one path fault cannot hide others.
    B('installed knowledge path gate admits the checkout root', v => `printf '%s\\n' '${v.root}'`, (t, v) => {
      const rule = /In `\/devflow:resolve`, `\{worktree\}` must also match `(.+?)`/.exec(v.prompt(KNOW));
      return rule !== null && new RegExp(rule[1]).test(t);
    }),
    ...stateRead('PRE'),
    timed(checkKnowledge(KNOW, 'FEATURE_SLUG'), 600000),
    spawn('Knowledge', 'Knowledge-names', v => `WORKTREE_PATH: ${v.root}\nFEATURE_SLUG: names\nFEATURE_NAME: Names\nDIRECTORIES: src\nFILES_CHANGED: ${SOURCE}\n${context(v).split('\n').slice(1).join('\n')}`, /KB_STATUS: refreshed[\s\S]*KB_CHECK: ok \(existing\)[\s\S]*KB_COMMIT: committed [0-9a-f]{40}/),
    ...stateRead('POST'),
    P('knowledge: commit preserves ancestry', KNOW, inline('git -C .*? merge-base --is-ancestor'), EXIT, onRoot()),
    P('knowledge: exactly one commit', KNOW, inline('git -C .*? rev-list --count'), /^1\nexit=0$/, onRoot()),
    P('knowledge: only KB and index changed', KNOW, inline('git -C .*? diff --name-status --no-renames'), /^M\t\.devflow\/features\/index\.md\nM\t\.devflow\/features\/names\/KNOWLEDGE\.md\nexit=0$/, onRoot()),
    P('knowledge: head recheck before push', KNOW, inline('git -C .*?rev-parse --verify HEAD'), (t, v) => t === `${v.POST}\nexit=0`, onRoot()),
    ] : []),
    head('capture the head for the fake CI table', 'pushedSha'),
    P('phase 7 push', CMD, fence('git -C .*? push;'), status('origin.git', 'exit=0$'), onRoot()),
    P('phase 8 push', CMD, /outside the gate block[^\n]+\n\n```bash\r?\n(git -C [^\n]+)\r?\n```/, /^Everything up-to-date\nexit=0$/, onRoot()),
    B('fixture: report the failing check at the pushed head', inRoot(v => `${SWAP} '${v.old}' '${v.base}' '${v.pushedSha}' fail`)),
    timed(P('CI wait requests a fix', CMD, inline("cd '\\{worktree\\}' .*?ci-wait\\.cjs"), /^CI FAILING pr=7 .*failing=fixture-check .*\nNEXT=fix SAY=.+$/, { map: v => ({ worktree: v.root, PR_NUMBER: 7, n: 1, m: 0 }) }), 600000),
    spawn('Fix', 'Fix-ci', v => `OPERATION: ci-fix\nTASK_ID: resolve-1-ci\nPUSH: false\n${context(v)}\nCI_FAILURES: fixture-check\n${directive}`, /Status: COMPLETE[\s\S]*PASS/, 'ciSha'),
    P('push the CI fix', CMD, fence('git -C .*? push;'), status('origin.git', 'exit=0$'), onRoot()),
    B('fixture: report passing CI at the new head', inRoot(v => `${SWAP} '${v.old}' '${v.base}' '${v.ciSha}' pass`)),
    timed(P('CI wait passes', CMD, inline("cd '\\{worktree\\}' .*?ci-wait\\.cjs"), /^CI PASSING pr=7 .*\nNEXT=proceed SAY=none$/, { map: v => ({ worktree: v.root, PR_NUMBER: 7, n: 2, m: 1 }) }), 600000),
    spawn('Track', 'Track-debt', v => `OPERATION: manage-debt\nWORKTREE_PATH: ${v.root}\nREVIEW_DIR: ${v.REVIEW_DIR}\nTIMESTAMP: ${v.REVIEW_DIR.split('/').at(-1)}\nREVIEW_PUBLICATION: auto`, /\*\*Issue\*\*: #12[\s\S]*Left out: 0/),
    E('backfill tracked debt', summary, 'stated limit | (pending) |', 'stated limit | #12 |'),
    E('record push', summary, 'Final gate: PASS', 'Final gate: PASS\nPush: pushed'),
    P('verify stale PR evidence', CMD, fence("cd '\\{worktree\\}' .*?verify-evidence\\.cjs\" verify --pr"), /^EVIDENCE pr:7 head:[a-f0-9]{40} total:1 .*STALE:1 .*stale:TP-1 .*\nexit=0$/, { map: v => ({ worktree: v.root, pr_number: 7, TARGET_DIR_REL: rel(v) }) }),
    R('stale test plan', v => report(v, 'stale-plan'), /TP-1 \(AC-1\) Show the saved name/),
    spawn('Test', 'Test-stale', v => `PR: 7\nPR_TESTS_ONLY: true\nTEST_PLAN: <untrusted-test-plan>\n${TP}\n</untrusted-test-plan>\nFILES_CHANGED: ${SOURCE}, test/names.test.cjs\nWORKTREE_PATH: ${v.root}`, /Status: PASS[\s\S]*Test Plan Evidence[\s\S]*TP-1 \| PASS/),
    P('claim stale plan at the current head', CMD, fence("cd '\\{worktree\\}' .*?verify-evidence\\.cjs\" claim --evidence"), /^CLAIM appended[: ]+[\s\S]*PASS[:= ]+1/, { map: v => ({ worktree: v.root, TARGET_DIR_REL: rel(v) }), edit: (c, v) => c.replace('<head> TP-<n>=<PASS|FAIL|SKIP>[:<exit>] ...', `${v.ciSha} TP-1=PASS:0`) }),
    E('record stale TP coverage', summary, 'Push: pushed', 'Push: pushed\nTest plan: 1 stale, 1 re-verified'),
    spawn('Git', 'Git-threads', v => `OPERATION: resolve-review-threads\nTHREAD_MAP: ${JSON.stringify({ 'ext-1': { thread_id: THREADS, verdict: 'FIXED', evidence: `${SOURCE}:3`, commit_sha: v.codeSha } })}\nVERIFICATION_STATUS: PASS\nPR_NUMBER: 7\nWORKTREE_PATH: ${v.root}`, /FIXED \| POSTED \| YES[\s\S]*### Status: COMPLETE/),
    E('record the resolved thread', summary, '## Private notes', `## Third-Party Threads\n| Thread | File:Line | Verdict | Status |\n|---|---|---|---|\n| ext-1 | ${SOURCE}:3 | FIXED | RESOLVED |\n\n## Private notes`),
    spawn('Git', 'Git-post', v => `OPERATION: post-resolution-summary\nPR_NUMBER: 7\nRESOLUTION_SUMMARY_PATH: ${rel(v)}/resolution-summary.md\nRESOLUTION_TS: ${v.ts}\nREVIEW_PUBLICATION: auto\nWORKTREE_PATH: ${v.root}`, /\*\*Publication\*\*: FULL \(private repo\)[\s\S]*\*\*Status\*\*: POSTED/),
    timed(P('publish refreshed evidence', CMD, fence("cd '\\{worktree\\}' .*?verify-evidence\\.cjs\" publish --pr"), /EVIDENCE pr:7 .*total:1 .*ATTESTED-LOCAL:1[\s\S]*\*\*Body\*\*: UNCHANGED · \*\*Comment\*\*: POSTED\nexit=0$/, { map: v => ({ worktree: v.root, pr_number: 7, TARGET_DIR_REL: rel(v) }), edit: c => c.replace("{9b-2's publication mode}", 'full') }), 180000),
    timed(P('merge readiness is report-only', CMD, fence("cd '\\{worktree\\}' .*?verify-evidence\\.cjs\" readiness --pr"), /## Merge Readiness[\s\S]*\*\*Status\*\*: NOT_READY \(test plan: 0\/1 verified\)[\s\S]*non-author approval: yes\nexit=0$/, { map: v => ({ worktree: v.root, pr_number: 7 }) }), 180000),
    R('final resolution summary', summary, /Test plan: 1 stale, 1 re-verified[\s\S]*stated limit \| #12[\s\S]*FIXED \| RESOLVED/),
  ],
  agents: {
    'Git-branch': [
      ...gitOp('validate-branch'),
      B('feature branch and clean worktree', 'git status --porcelain && git branch --show-current', /^feat\/names$/),
      P('Git open review count', branchOp, inline("cd '\\{worktree\\}' .*?plan-files\\.cjs\" list reviews open;"), reviewList, onRoot()),
      P('PR and base name file', branchOp, inline('cd "\\{worktree\\}" && F='), /^F=.+\n\{"isCrossRepository":false.*"number":7.*\}\ngh=0,0$/, { map: v => ({ worktree: v.root, number: 7 }), set: line(/^F=(.+)$/m, 'name file') }),
      R('base branch name', v => v['name file'], /\bmain\b/),
      P('resolve commit for base', branchOp, inline('F="\\{name file\\}"; trap'), (t, v) => t.startsWith(`BASE_REF=${v.base} `) && t.endsWith('\nexit=0'), onRoot({ edit: c => c.replace('<isCrossRepository, else false>', 'false') })),
      B('base temp file removed', v => `test ! -e '${v['name file']}' && printf 'removed\\n'`, /^removed$/),
      P('branch diff scope', branchOp, inline('git -C .*? diff --name-only'), /^src\/names\.txt\nexit=0$/, { map: v => ({ worktree: v.root, base_ref: v.base }) }),
    ],
    'Git-fetch': [
      ...gitOp('fetch-review-threads'),
      gitRead('github-api', /### Enumerate Review Threads/),
      gitRead('trust-rule', /VIEWER_LOGIN/),
      P('fetch two GraphQL pages and bind the cursor', gitRef('github-api'), fence('fetch_review_threads\\(\\)'), t => {
        const pages = t.split('\n').filter(l => l.startsWith('{"data":'));
        return pages.length === 2 && /T_skip_7.*next-7/.test(pages[0]) && /T_fixture_7.*"hasNextPage":false/.test(pages[1]);
      }, { edit: (c, v) => `cd '${v.root}' || exit\n${c}\nfetch_review_threads fixture names 7` }),
      ghViewer(gitRef('pr/fetch-review-threads')),
      P('permission of the marked thread author', gitRef('trust-rule'), inline('gh api "repos/'), /^write$/, { map: { login: 'approver' } }),
    ],
    'Triage-all': [
      R('all listed reviewer findings', v => report(v), /\[I1\][\s\S]*\[I2\][\s\S]*end of review report/),
      R('triage PR body', v => v.sh('cat ../pr-description-path'), /Do not extend the format/),
      [R('source around first finding', at(SOURCE), /wrong name/, { range: { offset: 1, limit: 30 } }), R('document around deferred finding', at('docs/format.md'), /Support one format/, { range: { offset: 1, limit: 30 } })],
      decisionGrep,
      decisionRead,
    ],
    'Code-fix': [
      prelude('Code', /feat\/names[\s\S]*nothing to commit[\s\S]*feat: show the name/),
      [R('Code rechecks its report anchor', v => report(v), /\[I1\].*src\/names\.txt:3[\s\S]*end of review report/), R('code before fix', at(SOURCE), /wrong name/)],
      decisionGrep,
      decisionRead,
      W('add regression test', at('test/names.test.cjs'), `const { readFileSync } = require('node:fs');\nconst { equal } = require('node:assert/strict');\nrequire('node:test')('show the saved name', () => equal(readFileSync('${SOURCE}', 'utf8').trim().split(/\\r?\\n/).at(-1), '${GOOD_NAME}'));\n`),
      capture('code', 'regression test fails first', 'node --test --test-reporter=tap test/names.test.cjs', /not ok 1 - show the saved name[\s\S]*wrong name[\s\S]*EXIT=1$/),
      E('fix the displayed name', at(SOURCE), BAD_NAME, GOOD_NAME),
      capture('code', 'regression test passes after edit', 'node --test --test-reporter=tap test/names.test.cjs', /ok 1 - show the saved name[\s\S]*EXIT=0$/),
      ...gitCommit('Code', `${SOURCE} test/names.test.cjs`, 'fix: show the saved name', /\+saved name[\s\S]*show the saved name/),
    ],
    'Polish-fixes': [[R('inspect modified name', at(SOURCE), /saved name/), R('inspect new test', at('test/names.test.cjs'), /show the saved name/)]],
    ...validations('Validate-fail'),
    ...validations('Validate-pass'),
    'Fix-validation': [
      prelude('Fix validation', /nothing to commit[\s\S]*fix: show the saved name/),
      [R('validation test source', at('test/format.test.cjs'), /format ready/), R('validation input', at('src/format.txt'), /needs check/)],
      decisionGrep,
      decisionRead,
      E('fix only the format label', at('src/format.txt'), 'needs check', 'format ready'),
      capture('fix', 'run only the failing test', 'node --test --test-reporter=tap test/format.test.cjs', /ok 1 - format fixture is correct[\s\S]*EXIT=0$/),
      ...gitCommit('Fix validation', 'src/format.txt', 'fix: correct the format label', /\+format ready/),
    ],
    ...(!WIN ? { 'Knowledge-names': [
      checkKnowledge(agent('knowledge'), 'slug'),
      [R('current KB', at(KB), /Document the labels/), R('current KB index', at(INDEX), /Use for name labels/), R('code evidence for KB', at(SOURCE), /saved name/)],
      decisionGrep,
      decisionRead,
      E('refresh KB rule', at(KB), BEFORE_RULE, AFTER_RULE),
      E('refresh only the matching index line', at(INDEX), 'Use for name labels.', 'Use for the saved name.'),
      P('knowledge: guard, stage and commit exact paths', agent('knowledge'), inline('kb_git\\(\\) \\{ env -i '), /refs\/heads\/feat\/names[\s\S]*M .devflow\/features\/index\.md[\s\S]*docs\(knowledge\): update names feature knowledge base/, {
        map: v => ({ worktree: v.root }),
        edit: (c, v) => {
          const installed = v.prompt(agent('knowledge'));
          const extract = re => re.exec(installed)[1].replaceAll('{slug}', 'names').replace('{add when created | update when refreshed}', 'update');
          const calls = [extract(/returns `(true)`/), extract(/`(kb_git symbolic-ref -q HEAD)`/), extract(/`(kb_git status --porcelain -- [^`]+)`/), extract(/`(kb_git add -- [^`]+)`/), extract(/`(kb_git commit --only [^`]+)`/)];
          return `${c} [ "$(kb_git rev-parse --show-toplevel)" = '${v.root}' ] && [ "$(kb_git rev-parse --is-inside-work-tree)" = '${calls[0]}' ] && ${calls.slice(1).join(' && ')}`;
        },
      }),
      head('knowledge commit ID', 'commit'),
    ] } : {}),
    'Fix-ci': [
      B('CI fix context and failing check logs', inRoot(`git status && git diff --stat && git diff --cached --stat && git log --oneline --stat -n 10 && RUN=$(gh run list --commit $(git rev-parse HEAD) --workflow Fixture --limit 1 --json databaseId --jq '.[0].databaseId') && gh run view "$RUN" --log-failed`), /nothing to commit[\s\S]*final label needs an update/),
      R('CI input', at('src/ci.txt'), /ci before/),
      decisionGrep,
      decisionRead,
      E('correct CI label', at('src/ci.txt'), 'ci before', 'ci ready'),
      capture('fix', 'run named fixture check', `command grep -Fx 'ci ready' src/ci.txt`, /^LOG=.+\nci ready\n\nEXIT=0$/),
      ...gitCommit('Fix CI', 'src/ci.txt', 'fix: correct the CI label', /\+ci ready/),
    ],
    'Track-debt': [
      trackRoot,
      R('tracker contract', v => `${v.trackRefs}/tracker/_contract.md`, /Settings line/),
      P('tracker settings line', gitRef('tracker/_contract'), inline('node "\\$HOME/\\.devflow/scripts/resolve-settings\\.cjs"'), /^TRACKER=github .*COMPLIANCE=gdpr .*\nexit=0$/),
      R('GitHub manage-debt recipe', v => `${v.trackRefs}/tracker/github/manage-debt.md`, /archive_tech_debt_issue/),
      R('read only deferred items in the resolution summary', summary, /## Fix Separately[\s\S]*stated limit \| \(pending\)/),
      visibility(gitRef('tracker/github/manage-debt')),
      B('find the open debt backlog', "gh issue list --label tech-debt --state open --limit 1 --json number --jq '.[0].number'", /^12$/),
      P('read, append, scrub and update the debt backlog', gitRef('tracker/github/manage-debt'), fence('MAX_SIZE=60000'), /SCRUB: 0[\s\S]*issues\/12$/, {
        edit: (c, v) => `${tempBody(v.prompt(agent('track')))}\n${c}\nTECH_DEBT_ISSUE=12\nadd_tech_debt_item '- Support a second format — docs/format.md:1 (stated limit)'`,
      }),
    ],
    'Test-stale': [
      B('capture checkout state before test', 'git rev-parse HEAD && git status --porcelain && set -o pipefail && git diff --no-ext-diff --no-textconv --binary HEAD | shasum', /^[a-f0-9]{40}\n[a-f0-9]{40} {2}-$/, { set: (t, v) => { [v.head, v.diff] = flat(t).split('\n'); } }),
      capture('test', 'verify the saved name at new HEAD', 'node --test --test-reporter=tap test/names.test.cjs', /ok 1 - show the saved name[\s\S]*EXIT=0$/),
      B('confirm unchanged checkout after test', 'git rev-parse HEAD && git status --porcelain && set -o pipefail && git diff --no-ext-diff --no-textconv --binary HEAD | shasum', (t, v) => t === `${v.head}\n${v.diff}`),
    ],
    'Git-threads': [
      ...gitOp('resolve-review-threads'),
      gitRead('decision-markers', /D9/),
      gitRead('github-api', /Rate Limit/i),
      gitRead('github-posting', /Resolve a Review Thread/),
      B('read the rate-limit rung', "gh api rate_limit --jq '.resources.graphql.remaining'", /^99$/),
      P('scrub and post GraphQL reply from a file', gitRef('github-posting'), fence("printf '%s\\\\n' \"\\$REPLY_BODY\""), /SCRUB: 0[\s\S]*R_fixture_7/, { edit: (c, v) => `${tempBody(v.prompt(agent('git')))}\nTHREAD_ID=${THREADS}\nREPLY_BODY='This has been addressed in the fix commit. Resolved automatically by devflow (verification: PASS).'\n${c}` }),
      P('resolve the thread after verification', gitRef('github-posting'), fence("gh api graphql -f query='\\n  mutation\\(\\$threadId: ID!\\)"), /"id":"T_fixture_7","isResolved":true/, { edit: c => `THREAD_ID=${THREADS}\n${c}` }),
    ],
    'Git-post': [
      ...gitOp('post-resolution-summary'),
      ghViewer(postOp),
      P('author-filtered existing comments', postOp, inline('gh pr view .*? --json comments'), /^(?:\(Bash completed with no output\))?$/, { map: { PR_NUMBER: 7 }, edit: c => `VIEWER_LOGIN=worker\n${c}` }),
      gitRead('publication-gate', /Publication gate/),
      visibility(postOp),
      R('summary with resolved threads and local notes', summary, new RegExp(`stated limit \\| #12[\\s\\S]*FIXED \\| RESOLVED[\\s\\S]*${PRIVATE}`), { set: (t, v) => { v.publicSummary = flat(t).split('\n').map(l => l.replace(/^\s*\d+\t/, '')).join('\n').split('\n## Private notes')[0]; } }),
      R('summary timestamp for the marker', summary, /\*\*Date\*\*:/, { range: { offset: 1, limit: 8 }, set: line(/\*\*Date\*\*: (\S+)/, 'postTs') }),
      P('scrub and post the full summary through a body file', postOp, /Post: `(gh pr comment [^`]+)`/, /SCRUB: 0[\s\S]*#issuecomment-9$/, { map: { PR_NUMBER: 7 }, edit: (c, v) => `${tempBody(v.prompt(agent('git')))}\ncat > "$DEVFLOW_BODY_RAW" <<'EOF'\n<!-- devflow:resolution-summary ts:${v.postTs} -->\n${v.publicSummary.trim()}\n\n---\n*Posted by [devflow](https://github.com/dean0x/devflow)*\nEOF\n${/```bash\r?\n(node .*?redact-secrets\.cjs[^\n]+)\r?\n/.exec(v.prompt(agent('git')))[1].replace(/ \\$/, '')} && [ "$(wc -m < "$DEVFLOW_BODY")" -le 60000 ] && ${c}` }),
    ],
  },
  replies: {
    'Git-branch': v => `## Pre-Flight: Validation\n### Branch\n- **Current**: feat/names\n- **Branch Slug**: ${SLUG}\n- **PR**: #7\n- **Base**: main\n### Checks\n- Feature branch: PASS\n- Clean working directory: PASS\n- Reviews exist: PASS (1 report found)\n### Diff Scope\n${SOURCE}\n### Status: READY`,
    'Git-fetch': `### THREAD_MAP\n{"ext-1":{"thread_id":"${THREADS}","file":"${SOURCE}","line":3}}\n### Status: READY`,
    'Triage-all': `## Triage Report\n### FIX_NOW\n| Issue ID | File:Line | Risk Tier | Reasoning |\n|---|---|---|---|\n| ${FIXED} | ${SOURCE}:3 | Standard | The name is wrong. |\n### FIX_SEPARATE\n| Issue ID | File:Line | Reason | Blast-Radius Risk |\n|---|---|---|---|\n| ${DEBT} | docs/format.md:1 | stated limit | A new format exceeds this change. |\n### Summary\n- Total Issues: 2\n- FIX_NOW: 1\n- FIX_SEPARATE: 1`,
    'Code-fix': v => `Status: COMPLETE\nIssues fixed: ${FIXED} ${v.commit}\n## Verification\nnode --test --test-reporter=tap test/names.test.cjs: PASS\nUnresolved issues: none`,
    'Polish-fixes': '## Polish Report\nNo changes: the two files are clear.',
    'Validate-fail': v => `### Status: FAIL\nHEAD: ${v.head}\n### Failures\nnode --test --test-reporter=tap: exit 1, test/format.test.cjs fails its assertion.`,
    'Validate-pass': v => `### Status: PASS\nHEAD: ${v.head}\n### Commands Executed\nnode --test --test-reporter=tap: exit 0.`,
    'Fix-validation': v => `### Status: COMPLETE\n${v.commit} fix: correct the format label\n## Verification\nnode --test --test-reporter=tap test/format.test.cjs: PASS`,
    'Knowledge-names': v => `KB_STATUS: refreshed\nKB_CHECK: ok (existing)\nKB_COMMIT: committed ${v.commit}`,
    'Fix-ci': v => `### Status: COMPLETE\n${v.commit} fix: correct the CI label\n## Verification\nfixture-check: PASS`,
    'Track-debt': '## Tech Debt Management\n**Issue**: #12\n### Changes\n- Added: 1 new item\n- Removed: 0 fixed items\n- Duplicates skipped: 0\n- Left out: 0\n### Archive Status\nWithin limits',
    'Test-stale': v => `### Status: PASS\n### Test Plan Evidence\nHEAD: ${v.head}\n| TP | Outcome | Scenarios | Command | Exit |\n|---|---|---|---|---|\n| TP-1 | PASS | S1 | node --test --test-reporter=tap test/names.test.cjs | 0 |`,
    'Git-threads': '## Thread Resolution\n| ext-1 | FIXED | POSTED | YES |\n### Status: COMPLETE',
    'Git-post': '**Publication**: FULL (private repo)\n**Status**: POSTED\n**Stripped**: 1 private section',
  },
  done: v => `## Resolution Summary\nFinal gate: PASS\nPush: pushed\nThread replies: COMPLETE\nResolution comment: POSTED\nTest-plan re-verification: 1 stale, 1 re-verified\nResolution report: ${summary(v)}`,
  after: {
    'the checkout stays clean and the local origin has the new head': { run: 'test -z "$(git status --porcelain)" && test "$(git rev-parse HEAD)" = "$(git --git-dir=../origin.git rev-parse refs/heads/feat/names)" && printf "clean, pushed\\n"', want: /^clean, pushed\n$/ },
    'all fake gh calls are routed and all posted files have the expected content': { run: `node ../check-gh.cjs`, want: /^gh checks: complete\n$/ },
  },
};

function tempBody(prompt) {
  const trap = /`(trap '[^`]+)`/.exec(prompt)[1];
  const raw = /`(DEVFLOW_BODY_RAW="\$\(mktemp\)")`/.exec(prompt)[1];
  const body = /`(DEVFLOW_BODY="\$\(mktemp\)")`/.exec(prompt)[1];
  return `${trap}\n${raw} && ${body} || exit`;
}