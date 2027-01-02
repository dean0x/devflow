import { A, B, P, POLICY, R, S, SETTINGS, W, line } from './lib.mjs';
const WIN = process.platform === 'win32';
const CR = 'commands/devflow/code-review.md';
const G = 'agents/devflow/git.md';
const ref = n => `skills/devflow:git/references/pr/${n}.md`;
const REPORT = f => `# ${f} Review Report\n\nNo finding. é\n\n<!-- end of review report -->`;
const gitRoot = P('reference root of Git', G, /Run `(d="\$\{CLAUDE_CONFIG_DIR:-\}"[^`]+)`/, /skills\/devflow[.:]git\/references\/$/m, { set: (t, v) => { v.refs = t.trim(); } });
const marker = 'M="$(git -C "{worktree_path}" rev-parse';
export default {
  command: '/devflow:code-review #7',
  init: ['--compliance', 'gdpr', '--behavior'],
  autocrlf: 'true',
  setup: `
    printf 'one\\ntwo\\n' > a.ts; printf '.devflow/*\\n!.devflow/features/\\n' > .gitignore
    mkdir -p .devflow/features/names
    printf -- '- **names** — names of things\\n' > .devflow/features/index.md
    printf -- '---\\ntype: feature\\n---\\n# Names\\n\\n## Overview\\n\\nx\\n\\n## Rules\\n\\n- **KB-AP-1** keep names\\n' > .devflow/features/names/KNOWLEDGE.md
    git add . && git commit -qm first
    git init -q --bare ../origin.git && git remote add origin ../origin.git && git push -q -u origin main && git remote set-head origin main
    rm -r .devflow/features && git checkout -q -- .devflow/features
    git checkout -q -b feat/names && printf 'three\\n' >> a.ts && git commit -qam second && git push -q -u origin feat/names
    mkdir -p .devflow/docs/design .devflow/curation
    printf '# Index\\n\\n- D1 names\\n\\n---\\nfooter\\n' > .devflow/curation/index.md
    printf -- '---\\nissue: 42\\nstatus: APPROVED\\n---\\n# Names\\n\\n## Overview\\n\\nx\\n\\n## Implementation Plan\\n\\n1. x\\n\\nSize forecast: files 1-2, added 10-20, removed 0-5, commits 1-2\\n\\n## PR Description Guidance\\n\\n- Problem Being Solved: names\\n\\n## Test Plan\\n\\n- [ ] TP-1 (AC-1) Reject a short name — method:local\\n' > .devflow/docs/design/names.2027-01-01_0900.md
    node "$(cd ~ && pwd)/.devflow/scripts/verify-evidence.cjs" seed --evidence "$(git rev-parse --show-toplevel)/.devflow/docs/evidence-feat-names.md" --plan "$(git rev-parse --show-toplevel)/.devflow/docs/design/names.2027-01-01_0900.md"
    echo "SET head_sha=$(git rev-parse HEAD)"; echo "SET base_sha=$(git rev-parse main)"`,
  gh: [
    { match: '^api repos/.owner./.repo. --jq .default_branch', out: 'main\n' },
    { match: '^pr view --json isCrossRepository --jq', out: 'false\n' },
    { match: '^pr view --json baseRefName --jq', out: 'main\n' },
    { match: '^pr view 7 --json body --jq', out: 'The body é.\n\nCloses #42\n' },
    { match: '^pr view 7 --json comments --jq', out: '' },
    { match: '^pr list --head feat/names', out: '7\tnames\tfeat/names\tOPEN\n' },
    { match: '^api user', out: 'someone\n' },
    { match: '^repo view --json visibility', out: 'PRIVATE\n' },
    { match: '^pr comment 7 --body-file', out: 'https://example.invalid/c/1\n' },
  ],
  main: [
    [B('worktree list', 'git worktree list --porcelain', /^worktree .+\nHEAD [0-9a-f]{40}\nbranch refs\/heads\/feat\/names/),
      SETTINGS(CR), POLICY(CR)].map((s, i) => i === 1 ? { ...s, map: v => ({ root: v.root }) } : s),
    P('round limit', CR, /Run `(cd '\{worktree\}' && node "\$HOME\/\.devflow\/scripts\/plan-files\.cjs" list reviews open; echo "exit=\$\?")`/, /^COUNT=0 STAMPS=0 DIR=none\nexit=0$/, { map: v => ({ worktree: v.root }) }),
    P('plans with PR guidance', CR, /`(command grep -l -E '\^## \(\[0-9\][^`]+)`/, (t, v) => t === `${v.root}/.devflow/docs/design/names.2027-01-01_0900.md\nexit=0`, { map: v => ({ path1: `${v.root}/.devflow/docs/design/names.2027-01-01_0900.md` }), edit: c => c.replace(' …', '') }),
    P('ranges of the plan', CR, /locate ranges once: ``(set -o pipefail; .+?)``/, /^5:# |PR Description Guidance\n[\s\S]*grep=0\n\s*\d+\nwc=0\n\s*1\ntail=0$/, { map: v => ({ path: `${v.root}/.devflow/docs/design/names.2027-01-01_0900.md` }) }),
    R('plan range', v => `${v.root}/.devflow/docs/design/names.2027-01-01_0900.md`, /Problem Being Solved/),
    B('branch slug', v => `git -C "${v.root}" branch --show-current`, /^feat\/names$/),
    P('render the test plan', CR, /\n(node "\$HOME\/\.devflow\/scripts\/verify-evidence\.cjs" render --plan[^\n]+)/, /TP-1[\s\S]*exit=0$/, { map: v => ({ worktree: v.root, branch_slug: 'feat-names' }), set: (t, v) => { v.block = t.replace(/\r/g, '').replace(/\n?exit=0\s*$/, ''); } }),
    A('Git', 'Git-ready', v => `OPERATION: ensure-pr-ready\nWORKTREE_PATH: ${v.root}\nPR_TEST_PLAN_BLOCK: ${v.block}\nAPPLY_CONVENTIONS: false`),
    B('head', v => `git -C "${v.root}" rev-parse HEAD`, /^[0-9a-f]{40}$/),
    B('marker folder', v => `ls "$(git -C "${v.root}" rev-parse --absolute-git-dir)/devflow/reviews/feat-names/.last-review-head" 2>&1; echo done`, /No such file/),
    P('claim the review folder', CR, /`(\(cd '\{worktree\}' && node "\$HOME\/\.devflow\/scripts\/plan-files\.cjs" claim reviews '\{branch-slug\}'\); echo "exit=\$\?")`/, /^RUN_DIR=.+\/\.devflow\/docs\/reviews\/feat-names\/[\d_-]+\nexit=0$/, { map: v => ({ worktree: v.root, 'branch-slug': 'feat-names' }), set: line(/RUN_DIR=(.+)/, 'REVIEW_DIR') }),
    P('PR body', CR, /\n(F='\{REVIEW_DIR\}\/pr-description'; gh pr view[^\n]+)/, /^exit=0$/, { map: { pr_number: 7 } }),
    R('PR body file', v => `${v.REVIEW_DIR}/pr-description.txt`, /The body é\.[\s\S]*Closes #42/),
    P('plan by issue', CR, /locate once: `(command grep -l -E '\^issue: [^`]+)`/, /names\.2027-01-01_0900\.md\nexit=0$/, { map: v => ({ N: 42, path1: `${v.root}/.devflow/docs/design/names.2027-01-01_0900.md` }), edit: c => c.replace(' …', '') }),
    P('plan is not tracked', CR, /run `(git -C '\{worktree\}' -c core\.fsmonitor=false --no-literal-pathspecs ls-files[^`]+)`/, /^exit=0$/, { map: v => ({ worktree: v.root, 'repo-relative path': '.devflow/docs/design/names.2027-01-01_0900.md' }) }),
    P('earlier resolutions', CR, /run `(cd '\{worktree\}' && node "\$HOME\/\.devflow\/scripts\/plan-files\.cjs" list reviews resolved; echo "exit=\$\?")`/, /^COUNT=0 STAMPS=1 DIR=none\nexit=0$/, { map: v => ({ worktree: v.root }) }),
    P('changed paths', CR, /\n(git -C "\{WORKTREE_PATH\}" diff --name-only[^\n]+\necho "exit=\$\?"\nwc -l [^\n]+)/, /^exit=0\n\s*1$/, { map: v => ({ WORKTREE_PATH: v.root, DIFF_RANGE: `${v.base_sha}...${v.head_sha}` }) }),
    R('paths.txt', v => `${v.REVIEW_DIR}/paths.txt`, /a\.ts/),
    P('config folder', CR, /run `(d="\$\{CLAUDE_CONFIG_DIR:-\}"; case[^`]+printf '%s\\n' "\$d")`/, /\.claude$/m, { set: (t, v) => { v.dir = t.trim(); } }),
    { ...R('gate level file', v => { const m = /Read `<that directory>(\/skills\/[^`]+code-review-levels\.md)`/.exec(v.prompt(CR)); return v.dir + m[1]; }, /docs-only|security/) },
    P('diff.patch', CR, /\n(git -C "\{WORKTREE_PATH\}" diff --no-color --no-ext-diff --no-textconv \{DIFF_RANGE\} > "\{REVIEW_DIR\}\/diff\.patch")/, undefined, { map: v => ({ WORKTREE_PATH: v.root, DIFF_RANGE: `${v.base_sha}...${v.head_sha}` }) }),
    P('roots', CR, /\n(node "\$HOME\/\.devflow\/scripts\/resolve-root\.cjs" "\{start\}"; echo "exit=\$\?")/, (t, v) => t === `WORKTREE=${v.root}\nLEDGER=${v.root}\nexit=0`, { map: v => ({ start: v.root }) }),
    R('decisions index', v => `${v.root}/.devflow/curation/index.md`, /D1 names/),
    P('notes', CR, /run once: `(node "\$HOME\/\.devflow\/scripts\/archive\.mjs" notes \{words\}; echo "exit=\$\?")`/, /exit=\d+$/, { map: { words: 'names' } }),
    P('knowledge index gate', CR, /Each Bash: `(r='\{worktree\}';[^`]+&&)`/, /^index\.md$/, { map: v => ({ worktree: v.root }), edit: (c, v) => `${c}${/Add `(if \[\[ -e index\.md[^`]+)`/.exec(v.prompt(CR))[1]}` }),
    R('knowledge index', v => `${v.root}/.devflow/features/index.md`, /\*\*names\*\* — names/),
    P('knowledge headings', CR, /Each Bash: `(r='\{worktree\}';[^`]+&&)`/, /^\+names\n(?:\.\/names\/KNOWLEDGE\.md:)?\d+:## Overview\r?\n(?:.*:)?\d+:## Rules/m, { map: v => ({ worktree: v.root }), edit: (c, v) => `${c}${/`(for s in \{slugs\};do p=[^\n]+?exit\}1')`/.exec(v.prompt(CR))[1].replace('{slugs}', 'names')}` }),
    R('knowledge rules', v => `${v.root}/.devflow/features/names/KNOWLEDGE.md`, /KB-AP-1/),
    [A('Review', 'Review-security', v => `Review security. Load Skill(skill="devflow:security").\nDIFF_FILE: ${v.REVIEW_DIR}/diff.patch`, { set: line(/agentId: (\w+)/, 'id1') }),
      A('Review', 'Review-compliance', v => `Review compliance.\nDIFF_FILE: ${v.REVIEW_DIR}/diff.patch`, { set: line(/agentId: (\w+)/, 'id2') })],
    P('collect by agent id', CR, /run `(\(cd '\{worktree\}' && node "\$HOME\/\.devflow\/scripts\/plan-files\.cjs" collect[^`]+)`/, WIN ? /^(plan-files: [^\n]+\n)?security: no copy\ncompliance: no copy\nexit=0$/ : /^security: saved\ncompliance: (saved|no copy)\nexit=0$/, { map: v => ({ worktree: v.root, pairs: `'security=${v.id1}' 'compliance=${v.id2}'` }) }),
    // Windows makes no report copies: the command writes each report itself and collects it in a second call.
    ...(WIN ? [
      ['Security', 'Compliance'].map(n => W(`${n} report as .part`, v => `${v.REVIEW_DIR}/${n.toLowerCase()}.md.part`, REPORT(n))),
      P('collect the two written reports', CR, /run `(\(cd '\{worktree\}' && node "\$HOME\/\.devflow\/scripts\/plan-files\.cjs" collect[^`]+)`/, /^security: saved\ncompliance: saved\nexit=0$/, { map: v => ({ worktree: v.root, pairs: "'security=@written' 'compliance=@written'" }) }),
    ] : []),
    W('report as .part', v => `${v.REVIEW_DIR}/review-summary.md.part`, '# Code Review Summary\n\n| Severity | n |\n|---|---|\n| High | 0 |\n\n<!-- end of review summary -->\n'),
    P('collect a written report', CR, /run `(\(cd '\{worktree\}' && node "\$HOME\/\.devflow\/scripts\/plan-files\.cjs" collect[^`]+)`/, /^review-summary: saved( \(format fault\))?\nexit=0$/, { map: v => ({ worktree: v.root, pairs: "'review-summary=@written'" }) }),
    A('Synthesize', 'Synthesize-review', v => `Mode: review\nREVIEW_BASE_DIR: ${v.REVIEW_DIR}`),
    A('Git', 'Git-post', v => `OPERATION: post-review-summary\nPR_NUMBER: 7\nREVIEW_SUMMARY_PATH: ${v.REVIEW_DIR.slice(v.root.length + 1)}/review-summary.md\nWORKTREE_PATH: ${v.root}\nHEAD_SHA: ${v.head_sha}`),
    P('review head marker', CR, /In one Bash call run `(M="\$\(git -C "\{worktree_path\}"[^`]+)`/, undefined, { map: v => ({ worktree_path: v.root, 'branch-slug': 'feat-names' }) }),
    B('marker reads back', v => `cat "$(git -C "${v.root}" rev-parse --absolute-git-dir)/devflow/reviews/feat-names/.last-review-head"`, (t, v) => t.trim() === v.head_sha),
    R('summary', v => `${v.REVIEW_DIR}/review-summary.md`, /Code Review Summary/),
  ],
  agents: {
    'Git-ready': [
      gitRoot,
      R('ensure-pr-ready', v => `${v.refs}pr/ensure-pr-ready.md`, /Operation: ensure-pr-ready/),
      B('state', v => `cd "${v.root}" && git status --porcelain && git branch --show-current`, /(^| M \.gitignore\n)feat\/names$/),
      B('a temp folder for the block', 'mktemp -d', /\S/, { set: (t, v) => { v.tmp = t.trim(); } }),
      W('the test-plan block', v => `${v.tmp}/block`, '<!-- devflow:test-plan:start -->\nx\n<!-- devflow:test-plan:end -->\n'),
      P('check block', ref('ensure-pr-ready'), /run `(node "\$HOME\/\.devflow\/scripts\/verify-evidence\.cjs" check block <file>; echo "exit=\$\?")`/, /exit=\d$/, { edit: (c, v) => c.replace('<file>', `"${v.tmp}/block"`) }),
      P('base name', ref('ensure-pr-ready'), /in one Bash call: `(cd "\{worktree\}" && F="\$\(mktemp\)"[^`]+)`/, /^F=\S+\nfalse\ngh=0,0$/, { map: v => ({ worktree: v.root }), set: line(/F=(\S+)/, 'F') }),
      R('base name file', v => v.F, /main/),
      P('resolve the base', ref('ensure-pr-ready'), /in one Bash call, `(F="\{name file\}"; trap[^`]+)`/, (t, v) => new RegExp(`^BASE_REF=${v.base_sha}\\b[\\s\\S]*exit=0$`).test(t), { map: v => ({ 'name file': v.F, worktree: v.root }), edit: c => c.replace('<isCrossRepository, else false>', 'false') }),
      B('the name file is gone', v => `ls "${v.F}" 2>&1`, /No such file/, { }),
      B('PR half', 'gh pr list --head feat/names --state open --limit 1', /^7\t/),
    ],
    'Review-security': [
      S('devflow:security'),
      R('the diff', v => `${v.REVIEW_DIR_()}/diff.patch`, /\+three/),
    ],
    'Review-compliance': [S('devflow:compliance'), R('gdpr reference', v => `${v.sk('compliance')}/references/gdpr.md`, /GDPR/)],
    'Synthesize-review': [B('reports', v => `ls "${v.REVIEW_DIR_()}"`, /security\.md/)],
    'Git-post': [
      gitRoot,
      R('post-review-summary', v => `${v.refs}pr/post-review-summary.md`, /Operation: post-review-summary/),
      R('publication gate', v => `${v.refs}publication-gate.md`, /Publication gate/),
      B('viewer', "gh api user --jq '.login'", /^someone$/),
      B('comments', `VIEWER_LOGIN=someone; gh pr view 7 --json comments --jq '[.comments[] | select(.author.login == "'"$VIEWER_LOGIN"'")] | .[].body'`),
      P('visibility', ref('post-review-summary'), /`(gh repo view --json visibility --jq '\.visibility')`/, /^PRIVATE$/),
      R('summary', v => `${v.REVIEW_DIR_()}/review-summary.md`, /Code Review Summary/),
      B('scrub and post', v => `DEVFLOW_BODY_RAW="$(mktemp)"; DEVFLOW_BODY="$(mktemp)"; trap 'GATE=$?; rm -- "$DEVFLOW_BODY_RAW" "$DEVFLOW_BODY" 2>/dev/null; exit "$GATE"' EXIT INT TERM; cat > "$DEVFLOW_BODY_RAW" <<'X'\n<!-- devflow:review-summary cycle:1 -->\n## Code Review — Cycle 1 é\nMade-up text\nX\nnode "$HOME/.devflow/scripts/redact-secrets.cjs" "$DEVFLOW_BODY_RAW" "$DEVFLOW_BODY" && gh pr comment 7 --body-file "$DEVFLOW_BODY"; echo "exit=$?"`, /SCRUB: 0[\s\S]*https:\/\/example\.invalid\/c\/1\nexit=0$/),
    ],
  },
  replies: {
    'Review-security': REPORT('Security'), 'Review-compliance': REPORT('Compliance'),
    'Git-ready': '### Branch\n- **Base**: main\n### Status: READY', 'Synthesize-review': '# Code Review Summary\n\n<!-- end of review summary -->', 'Git-post': '**Status**: POSTED',
  },
  after: {
    'the worktree stays clean': { run: 'git status --porcelain; echo end', want: /^( M \.gitignore\n)?end\n$/ },
    'no temp file with a strange name in the repo': { run: 'ls', want: /^a\.ts\n$/ },
  },
};
