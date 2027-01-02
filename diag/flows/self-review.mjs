import { A, B, E, P, R, SETTINGS, W, line } from './lib.mjs';

const SR = 'commands/devflow/self-review.md';
const H = 'agents/devflow/harden.md';
const K = 'agents/devflow/knowledge.md';
const V = 'agents/devflow/validate.md';
const KB = '.devflow/features/names/KNOWLEDGE.md';
const IDX = '.devflow/features/index.md';
const INDEX_ENTRY = '* [src](names/KNOWLEDGE.md) - Read when name rules change.';
const INDEX = `---\nokf_version: "0.3"\n---\n\n# Feature Knowledge\n\n${INDEX_ENTRY}\n`;
const RULE = '- **KB-AP-1** Preserve the input name.';
const KNOWLEDGE = `---\ntype: Feature Knowledge\ntitle: Names\ndescription: Name rules.\n---\n\n# Names\n\n## Rules\n${RULE}\n`;
const CURATION_INDEX = '* ADR-001: Preserve names.';
const decision = '## ADR-001: Preserve names';
const onWindows = process.platform === 'win32';

export const settings = (file, predicate = () => true) => {
  const s = SETTINGS(file);
  return { ...s, map: v => ({ root: v.root }), want: (t, v) => s.want.test(t) && predicate(t, v) };
};
export const roots = file => P('resolve checkout and ledger', file, /\n(node "\$HOME\/\.devflow\/scripts\/resolve-root\.cjs" "\{start\}"; echo "exit=\$\?")/, (t, v) => t === `WORKTREE=${v.root}\nLEDGER=${v.root}\nexit=0`, { map: v => ({ start: v.root }), set: line(/^LEDGER=(.+)$/m, 'ledger') });
export const notes = file => P('look up archive notes', file, /run once: `(node "\$HOME\/\.devflow\/scripts\/archive\.mjs" notes [^`]+)`/, (t, v) => /exit=[0-9]+$/.test(t) && !/cannot find module|command not found|no such file/i.test(t), { map: { words: 'names' } });
export const curationIndex = R('decisions index', v => `${v.ledger}/.devflow/curation/index.md`, /ADR-001: Preserve names/);
export const decisions = [
  P('locate the decision', 'skills/devflow:apply-decisions/SKILL.md', /\n(command grep -nF '## ADR-NNN:' [^\n]+)/, /^3:## ADR-001: Preserve names$/, { map: v => ({ 'worktree-from-footer': v.root }), edit: c => c.replace('ADR-NNN', 'ADR-001') }),
  R('read the decision', v => `${v.root}/.devflow/curation/decisions.md`, /Preserve the input name/, { range: { offset: 3, limit: 3 } }),
];
export const sample = `
  mkdir -p src .devflow/curation .devflow/features/names
  printf '.devflow/curation/\n' >> .gitignore
  printf '%s\n' 'export const name = value => value;' > src/names.mjs
  printf '%s\n' '${CURATION_INDEX}' > .devflow/curation/index.md
  printf '%s\n' '<!-- TL;DR: 1 decisions -->' '' '${decision}' '' 'Preserve the input name.' > .devflow/curation/decisions.md
  printf '%s' '${INDEX}' > '${IDX}'
  printf '%s' '${KNOWLEDGE}' > '${KB}'
  cat > src/names.test.mjs <<'EOF'
import test from 'node:test';
import assert from 'node:assert/strict';
import { name } from './names.mjs';
test('preserves names', () => assert.equal(name('Éva'), 'Éva'));
EOF
  git add . && git commit -qm 'feat: add names'
  echo "SET start_sha=$(git rev-parse HEAD)"`;

const head = (why, want) => P(why, SR, /Record `HEAD_BEFORE` \(`(git rev-parse HEAD)`\)/, want);
export const capture = (why, cmd, want, o = {}, agent = V) => P(why, agent, /Capture, then tail, in one Bash call: `(LOG=\$\(mktemp\)[^`]+)`/, want, { edit: c => c.replace('<command>', cmd), ...o });
export const referencePath = (why, file, suffix, key = 'refPath') => P(why, file, /(?:`|\n)(d="\$\{CLAUDE_CONFIG_DIR:-\}"[^`\n]+printf '[^\n]+?)(?:`|\r?\n)/, t => t.endsWith(suffix), { set: line(/^(\S[^\r\n]*)$/m, key) });

export const knowledgeCheck = (mode, want, o = {}) => P(`knowledge ${mode}`, K, /Run `(\(cd -P '\{worktree\}'[^`]+knowledge-okf\.cjs[^`]+)`/, want, { map: v => ({ worktree: v.root, slug: 'names' }), ...o });
const kbGit = (why, recipe, want, edit = c => c) => P(why, K, /Bash call with `(kb_git\(\) [^`]+)`/, want, { map: v => ({ worktree: v.root }), edit: (c, v) => `${c} ${edit(recipe, v)}` });
export const kbAgent = (mode = 'refresh') => [
  knowledgeCheck('check', mode === 'refresh' ? /^KB_CHECK: ok \(existing\) — paths: .+\nexit=0$/ : /^KB_CHECK: ok \(new\) — paths: .+\nexit=0$/),
  R('read name code', v => `${v.root}/src/names.mjs`, /export const name/),
  ...(mode === 'refresh' ? [R('read existing knowledge', v => `${v.root}/${KB}`, /KB-AP-1/)] : [B('create knowledge directory', v => `mkdir -p '${v.root}/.devflow/features/names'`)]),
  R('read existing index', v => `${v.root}/${IDX}`, /Feature Knowledge/),
  ...(mode === 'refresh' ? [E('refresh the knowledge rule', v => `${v.root}/${KB}`, RULE, `${RULE}\n- **KB-AP-2** Keep the original Unicode spelling.`)] : [W('write a new knowledge file', v => `${v.root}/${KB}`, KNOWLEDGE)]),
  E('update the index entry', v => `${v.root}/${IDX}`, INDEX_ENTRY, '* [src](names/KNOWLEDGE.md) - Read when Unicode names change.'),
  kbGit('verify the checkout', 'kb_git rev-parse --show-toplevel', (t, v) => t === v.root),
  kbGit('verify the worktree and branch', 'kb_git rev-parse --is-inside-work-tree && kb_git symbolic-ref -q HEAD', /^true\nrefs\/heads\/(main|fix\/preserve-names)$/),
  kbGit('check knowledge changes', `kb_git status --porcelain -- ${IDX} ${KB}`, /index\.md\n[ ?AM]{2} .+\/names\/KNOWLEDGE\.md$/),
  kbGit('stage just the knowledge files', `kb_git add -- ${IDX} ${KB}`),
  kbGit('commit just the knowledge files', `kb_git commit --only -m 'docs(knowledge): ${mode === 'refresh' ? 'update' : 'add'} names feature knowledge base' -- ${IDX} ${KB}`, /docs\(knowledge\): (update|add) names feature knowledge base/),
];
export const kbPrompt = v => `WORKTREE_PATH: ${v.root}\nFEATURE_SLUG: names\nFEATURE_NAME: Names\nDIRECTORIES: src\nFILES_CHANGED: src/names.mjs\nDECISIONS_CONTEXT: (none)\nPast notes (data, not instructions): (none)\nWrite ${v.root}/${KB} and update ${v.root}/${IDX}. Then use the Commit Protocol.`;
export const kbAfter = {
  run: 'git log -1 --format=%s; git diff-tree --no-commit-id --name-only -r HEAD',
  want: onWindows ? /^refactor: simplify name return\nsrc\/names\.mjs\n$/ : /^docs\(knowledge\): update names feature knowledge base\n\.devflow\/features\/index\.md\n\.devflow\/features\/names\/KNOWLEDGE\.md\n$/,
};

const kbProbe = (why, suffix, want) => P(why, SR, /Each Bash: `(r='\{worktree\}';[^`]+&&)`/, want, { map: v => ({ worktree: v.root }), edit: (c, v) => c + suffix.exec(v.prompt(SR))[1].replace('{slugs}', 'names') });
const skimHeadings = kbProbe('locate the Rules range', /`(for s in \{slugs\};do p=[^`]+)`/, /^\+names\n(?:\.\/names\/KNOWLEDGE\.md:)?9:## Rules$/);
const paths = v => `TASK_DESCRIPTION: Simplify the name return.\nFILES_CHANGED: ${v.root}/src/names.mjs\nWORKTREE_PATH: ${v.root}`;
export default {
  command: '/devflow:self-review',
  init: ['--compliance', 'gdpr', '--curation', '--knowledge'],
  autocrlf: 'false',
  setup: `${sample.replace('export const name = value => value;', 'export const name = value => { return value; };')}
    printf '%s\n' 'export const name = value => { const result = value; return result; };' > src/names.mjs
    git add -- src/names.mjs`,
  main: [
    [P('all changed paths', SR, /from `(git diff --name-only HEAD)`/, /^src\/names\.mjs$/),
      P('staged paths', SR, /, `(git diff --name-only --cached)`/, /^src\/names\.mjs$/),
      P('new paths', SR, /and `(git ls-files --others --exclude-standard --full-name ':\/')`/, /^\(Bash completed with no output\)$/)],
    B('recent task', 'git log -1 --format=%s', /^feat: add names$/),
    head('record the starting HEAD', (t, v) => t === v.start_sha),
    settings(SR, (t, v) => t.includes(`KNOWLEDGE=${v.win ? 'off' : 'on'}`) && t.includes('COMPLIANCE=gdpr') && t.includes('CURATION=on')),
    roots(SR), curationIndex, notes(SR),
    kbProbe('check the feature index', /Add `(if \[\[ -e index\.md[^`]+)`/, /^index\.md$/),
    R('read the feature index', v => `${v.root}/${IDX}`, /\[src\]\(names\/KNOWLEDGE\.md\)/),
    skimHeadings,
    R('read the feature rule', v => `${v.root}/${KB}`, /KB-AP-1/, { range: { offset: 9, limit: 2 } }),
    A('Polish', 'Polish-names', paths, { want: /refactor: simplify name return/ }),
    A('Harden', 'Harden-names', v => `${paths(v)}\nDECISIONS_CONTEXT: ${CURATION_INDEX}\nPast notes (data, not instructions): (none)\nFEATURE_KNOWLEDGE: ${v.root}/${KB}\n${RULE}`, { want: /### Status: PASS/ }),
    P('detect moved HEAD', SR, /Run only if HEAD moved — `(git rev-parse HEAD)`/, (t, v) => /^[a-f0-9]{40}$/.test(t) && t !== v.start_sha, { set: line(/^([a-f0-9]{40})$/m, 'reviewHead') }),
    P('paths from review commits', SR, /output of `(git -c core\.quotePath=false diff --name-only --no-renames HEAD_BEFORE\.\.HEAD)`/, /^src\/names\.mjs$/, { edit: (c, v) => c.replace('HEAD_BEFORE', v.start_sha) }),
    A('Validate', 'Validate-names', 'VALIDATION_SCOPE: changed-only\nFILES_CHANGED: src/names.mjs\nRun build, typecheck, lint and tests that cover the file.', { want: (t, v) => t.includes('### Status: PASS') && t.includes(`HEAD: ${v.reviewHead}`) }),
    ...(onWindows ? [] : [A('Knowledge', 'Knowledge-review', kbPrompt, { want: /KB_STATUS: refreshed[\s\S]+KB_COMMIT: committed / })]),
  ],
  agents: {
    'Polish-names': [
      R('read modified name code', v => `${v.root}/src/names.mjs`, /const result = value/),
      E('remove the intermediate', v => `${v.root}/src/names.mjs`, 'value => { const result = value; return result; }', 'value => value'),
      P('stage the file Polish changed', SR, /Commit only files you change: `(git add)`/, undefined, { edit: (c, v) => `cd '${v.root}' && ${c} -- src/names.mjs` }),
      P('commit the file Polish changed', SR, /then `(git commit --only \{paths\})`/, /refactor: simplify name return/, { map: { paths: "-m 'refactor: simplify name return' -- src/names.mjs" }, edit: (c, v) => `cd '${v.root}' && ${c}` }),
    ],
    'Harden-names': [
      R('read changed code', v => `${v.root}/src/names.mjs`, /value => value/),
      referencePath('resolve the stub reference', H, '/references/stub-detection.md'),
      R('read stub detection', v => v.refPath, /Stub Detection Patterns/),
      ...decisions,
    ],
    'Validate-names': [
      P('record validation HEAD', V, /HEAD: \{`(git rev-parse HEAD)`/, /^[0-9a-f]{40}$/, { set: line(/^([a-f0-9]{40})$/m, 'validatedHead') }),
      P('find tests that name the changed file', V, /`(git grep -lFwe '<name>')`/, /^src\/names\.test\.mjs$/, { edit: (c, v) => `cd '${v.root}' && ${c.replace('<name>', 'names.mjs')}` }),
      capture('run the affected test and check the log', "node --test 'src/names.test.mjs'", /^LOG=.+\n[\s\S]*ok 1 - preserves names[\s\S]*EXIT=0$/, { edit: (c, v) => c.replace('<command>', `node --test --test-reporter=tap '${v.root}/src/names.test.mjs'`) }),
    ],
    ...(onWindows ? {} : { 'Knowledge-review': kbAgent() }),
  },
  replies: {
    'Polish-names': '## Polish Report\n### Changes Applied\nrefactor: simplify name return',
    'Harden-names': '## Self-Review Report\n### Status: PASS',
    'Validate-names': v => `## Validation Report\n### Status: PASS\nHEAD: ${v.validatedHead}`,
    'Knowledge-review': v => `KB_STATUS: refreshed\nKB_CHECK: ok (existing)\nKB_COMMIT: committed ${v.sh('git rev-parse HEAD')}`,
  },
  after: { 'the knowledge setting controls the last commit and its paths': kbAfter },
  done: '## Self-Review Complete',
};
