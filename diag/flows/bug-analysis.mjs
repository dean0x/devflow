import { A, B, P, POLICY, R, S, SETTINGS, W, line } from './lib.mjs';

const C = 'commands/devflow/bug-analysis.md';
const G = 'agents/devflow/git.md';
const Y = 'agents/devflow/synthesize.md';
const D = 'skills/devflow:apply-decisions/SKILL.md';
const F = 'skills/devflow:apply-feature-knowledge/SKILL.md';
const ref = 'skills/devflow:git/references/pr/ensure-pr-ready.md';
const branch = 'feat/names';
const slug = 'feat-names';
const plan = '.devflow/docs/design/names.2027-01-01_0900.md';
const focus = { security: ['security'], functional: ['regression', 'reliability', 'complexity'], integration: ['regression', 'consistency'], usability: ['consistency', 'reliability'] };
const names = Object.keys(focus);
const caps = s => s[0].toUpperCase() + s.slice(1);
const report = n => `# ${caps(n)} Bug Analysis\n\n**Branch**: ${branch} -> main\n\nNo fixture bug.\n\n<!-- end of bug analysis report -->`;
const summary = '# Bug Analysis Summary\n\n## Risk Assessment: CLEAN\n\nNo bugs found above confidence threshold.\n\n## Bug Summary\n\nAll four reports saved.\n\n<!-- end of bug analysis summary -->';
const win = process.platform === 'win32';
const repo = name => v => `${v.root}/${name}`;
const base = v => v.sh(`printf '%s\\n' "${v.root}/.devflow/docs/bug-analysis/${slug}/"*`);
const range = v => `${v.base_sha}...${v.head_sha}`;
const staticStatus = 'semgrep: completed\nsnyk: completed\ncodeql: completed';
const staticReport = '# Static findings\n\n' + staticStatus + '\n\n| Tool | File | Line | Level | Rule | Message |\n|---|---|---|---|---|---|\n| semgrep | api/names.ts | 1 | error | fixture | Synthetic marker, not a bug |\n| snyk | api/names.ts | 1 | warning | fixture | Synthetic marker, not a bug |\n| codeql | api/names.ts | 1 | warning | fixture | Synthetic marker, not a bug |\n';
const sarif = (message, level = 'warning') => JSON.stringify({ version: '2.1.0', runs: [{ tool: { driver: { name: 'fixture' } }, results: [{ ruleId: 'fixture', level, message: { text: message }, locations: [{ physicalLocation: { artifactLocation: { uri: 'api/names.ts' }, region: { startLine: 1 } } }] }] }] });
const mkScanner = (name, body) => `BIN="$(dirname "$(command -v gh)")"\ncat > "$BIN/${name}" <<'MOCK'\n#!/bin/bash\n${body}\nMOCK\nchmod +x "$BIN/${name}"`;
const collect = (list, written = false) => P(`collect ${list.join(', ')}${written ? ' from Write' : ''}`, C, /`(\(cd '\{worktree\}' && node "\$HOME\/\.devflow\/scripts\/plan-files\.cjs" collect[^`]+)`/,
  list.map(n => `${n}: ${written || !win ? 'saved' : 'no copy'}\n`).join('') + 'exit=0', {
    map: v => ({ worktree: v.root, pairs: list.map(n => `'${n}=${written ? '@written' : v[n]}'`).join(' ') }),
  });
const fallback = list => win ? [list.map(n => W(`stage ${n}`, v => `${v.ANALYSIS_DIR}/${n}.md.part`, `${n === 'bug-analysis-summary' ? summary : report(n)}\n`)), collect(list, true)] : [];
const saveID = n => line(/agentId: ([A-Za-z0-9_-]{1,64})\b/, n);
const kbGate = (why, tail, want) => P(why, C, /Each Bash: `(r='\{worktree\}';[^`]+&&)`/, want, {
  map: v => ({ worktree: v.root }), edit: (c, v) => c + tail.exec(v.prompt(C))[1].replace('{slugs}', 'names'),
});
const staticMap = v => ({ worktree: v.root, DIFF_RANGE: range(v), lang: 'javascript-typescript' });
const scanner = (why, rx, want, opts = {}) => P(why, C, rx, want, {
  map: v => ({ ...staticMap(v), ...opts }),
});
const counts = (tools, want) => scanner(`count ${tools} results`, /\n(cd "\{ANALYSIS_DIR\}" \|\| exit\nL='def L[\s\S]+?)\n```/, want, { tools });
const selectBlock = t => /<!-- devflow:test-plan -->[\s\S]*?<!-- \/devflow:test-plan -->/.exec(t)?.[0];
const verifyPlan = t => /<!-- devflow:test-plan -->[\s\S]*TP-1[\s\S]*<!-- \/devflow:test-plan -->\nexit=0$/.test(t);

export default {
  command: '/devflow:bug-analysis',
  init: ['--compliance', 'gdpr', '--curation', '--knowledge', '--plugin=bug-analysis'],
  autocrlf: 'false',
  setup: `
    printf '.devflow/\\n' > .gitignore
    mkdir -p api render .devflow/docs/design .devflow/features/names .devflow/curation
    printf 'export const name = "base";\\n' > api/names.ts
    printf 'export const screen = "base";\\n' > render/view.tsx
    printf -- '- **names** — name fixtures\\n' > .devflow/features/index.md
    printf '# Names\\n\\n## Rules\\n\\n- **KB-AP-1** Keep names as text.\\n' > .devflow/features/names/KNOWLEDGE.md
    printf '# Active Decisions\\n\\n- ADR-001: Names\\n' > .devflow/curation/index.md
    printf '# Decisions\\n\\n## ADR-001: Names\\n\\nKeep names as text.\\n' > .devflow/curation/decisions.md
    printf -- '---\\nstatus: APPROVED\\n---\\n# Names\\n\\n## Acceptance Criteria\\n| ID | Criterion | Type | Testable Condition |\\n|---|---|---|---|\\n| AC-1 | Name | functional | Keep names as text |\\n\\n## Test Plan\\n- [ ] TP-1 (AC-1) Keep names as text — method:local\\n' > '${plan}'
    git add . && git commit -qm 'chore: seed bug analysis'
    git init -q --bare ../origin.git && git remote add origin ../origin.git
    git push -q -u origin main && git remote set-head origin main
    git switch -q -c '${branch}'
    printf 'export const name = "café";\\n' > api/names.ts
    printf 'export const screen = "café";\\n' > render/view.tsx
    git commit -qam 'feat: use café names'
    root=$(git rev-parse --show-toplevel)
    node "$HOME/.devflow/scripts/verify-evidence.cjs" seed --evidence "$root/.devflow/docs/evidence-${slug}.md" --plan "$root/${plan}"
    gd=$(git rev-parse --absolute-git-dir)
    mkdir -p "$gd/devflow/bug-analysis/${slug}"
    git rev-parse main > "$gd/devflow/bug-analysis/${slug}/.last-analysis-head"
    ${mkScanner('semgrep', `[[ "$*" == 'scan --config auto --sarif --quiet -- api/names.ts render/view.tsx' ]] || exit 2\nprintf '%s\\n' '${sarif('Synthetic marker, not a bug', 'error')}'`)}
    ${mkScanner('snyk', `[[ "$*" == 'code test --sarif' ]] || exit 2\nprintf '%s\\n' '${sarif('Synthetic marker, not a bug')}'\nexit 1`)}
    ${mkScanner('codeql', `case "$1 $2" in\n'database create') [[ "$4" == --language=javascript-typescript && "$5" == --source-root=* ]] && mkdir -p "$3" ;;\n'database analyze') [[ -d "$3" && "$4" == --format=sarif-latest && "$5" == --output=* ]] && printf '%s\\n' '${sarif('Synthetic marker, not a bug')}' > "\${5#--output=}" ;;\n*) exit 2 ;;\nesac`)}
    echo "SET base_sha=$(git rev-parse main)"; echo "SET head_sha=$(git rev-parse HEAD)"`,
  gh: [
    { match: '^api repos/\\{owner\\}/\\{repo\\} --jq \\.default_branch$', out: 'main\n' },
    { match: '^api --method GET repos/\\{owner\\}/\\{repo\\}/contents/\\.devflow/project\\.json ', exit: 1, err: 'HTTP 404\n' },
    { match: '^pr view --json number', exit: 1, err: 'no pull requests found\n' },
    { match: '^pr create --title Use names --body-file ', out: 'https://example.invalid/pull/7\n' },
    { match: '^pr view --json isCrossRepository --jq', out: 'false\n' },
    { match: '^pr view --json baseRefName --jq', out: 'main\n' },
    { match: '^pr view 7 --json body --jq', out: 'Use café names.\n' },
  ],
  main: [
    { ...POLICY(C), want: /^EVIDENCE_POLICY=required SOURCE=\S+ REF=main\b[^\n]*\nexit=0$/ },
    P('resolve worktree and ledger', C, /(node "\$HOME\/\.devflow\/scripts\/resolve-root\.cjs"[^\n]*)/, (t, v) => t === `WORKTREE=${v.root}\nLEDGER=${v.root}\nexit=0`, { map: v => ({ start: v.root }) }),
    P('derive branch slug', C, /`(git -C "\{worktree\}" branch --show-current)`/, /^feat\/names$/, { map: v => ({ worktree: v.root }) }),
    P('render evidence test plan', C, /\n(node "\$HOME\/\.devflow\/scripts\/verify-evidence\.cjs" render[^\n]+)/, verifyPlan, {
      map: v => ({ worktree: v.root, branch_slug: slug }), set: (t, v) => { v.block = selectBlock(t); },
    }),
    A('Git', 'Git-ready', v => `OPERATION: ensure-pr-ready\nWORKTREE_PATH: ${v.root}\nPR_TEST_PLAN_BLOCK: ${v.block}\nAPPLY_CONVENTIONS: false`, { want: /Branch Slug\*\*: feat-names[\s\S]*\*\*PR\*\*: #7[\s\S]*READY/ }),
    P('read HEAD', C, /`(git -C "\{worktree\}" rev-parse HEAD)`/, (t, v) => t === v.head_sha, { map: v => ({ worktree: v.root }) }),
    P('locate git metadata', C, /`(git -C "\{worktree\}" rev-parse --absolute-git-dir)`/, (t, v) => t === `${v.root}/.git`, { map: v => ({ worktree: v.root }), set: line(/^(.+)$/, 'gd') }),
    R('read previous analysis head', v => `${v.gd}/devflow/bug-analysis/${slug}/.last-analysis-head`, (t, v) => t.includes(v.base_sha)),
    P('verify previous analysis head is a commit', C, /`(git -C "\{worktree\}" cat-file -t \{sha\})`/, /^commit$/, { map: v => ({ worktree: v.root, sha: v.base_sha }) }),
    P('claim one analysis directory', C, /`(\(cd '\{worktree\}' && node "\$HOME\/\.devflow\/scripts\/plan-files\.cjs" claim bug-analysis[^`]+)`/, /^RUN_DIR=.+\/\.devflow\/docs\/bug-analysis\/feat-names\/[\d_-]+\nexit=0$/, { map: v => ({ worktree: v.root, 'branch-slug': slug }), set: line(/^RUN_DIR=(.+)$/m, 'ANALYSIS_DIR') }),
    P('fetch PR body to analysis directory', C, /\n(F='\{ANALYSIS_DIR\}\/pr-description'; gh pr view[^\n]+)/, /^exit=0$/, { map: { pr_number: 7 } }),
    P('changed paths', C, /\n(CHANGED_FILES=\$\(git diff --name-only \{DIFF_RANGE\}\))/, /^api\/names\.ts\nrender\/view\.tsx$/, { map: staticMap, edit: c => `${c} && printf '%s\\n' "$CHANGED_FILES"` }),
    scanner('scanner availability and changed extensions', /\n(for t in semgrep snyk codeql jq;[^\n]+\nset -o pipefail[^\n]+)/, /^semgrep=.+\/bin\/semgrep\nsnyk=.+\/bin\/snyk\ncodeql=.+\/bin\/codeql\njq=(?!no$).+\nts\ntsx$/),
    scanner('Semgrep fixture through the prompt pipeline', /\n(cd "\{worktree\}" \|\| exit\nset -o pipefail; git diff[^\n]+\nmv [^\n]+\nprintf [^\n]+)/, /^exit=0$/),
    scanner('Snyk fixture with the changed file filter', /\n(cd "\{worktree\}" \|\| exit\nsnyk code test[\s\S]+?)\n```/, /^total=1 kept=1\n\nexit=1$/),
    counts('semgrep snyk', /^semgrep docs=1 results=1 error=1 warning=0 note=0\nsnyk docs=1 results=1 error=0 warning=1 note=0$/),
    // Use --full's other trigger without skipping the incremental lookup: one HIGH fixture finding triggers CodeQL.
    scanner('CodeQL fixture creates and removes a temporary database', /\n(CODEQL_TMP=\$\(mktemp -d\)[\s\S]+?)\n```/, /^exit=0$/),
    counts('codeql', /^codeql docs=1 results=1 error=0 warning=1 note=0$/),
    R('read top static findings', v => `${v.ANALYSIS_DIR}/findings-top.tsv`, /semgrep\s+api\/names\.ts\s+1\s+error[\s\S]*snyk\s+api\/names\.ts[\s\S]*codeql\s+api\/names\.ts/),
    W('save scanner status and findings', v => `${v.ANALYSIS_DIR}/static-findings.md`, staticReport),
    { ...SETTINGS(C), map: v => ({ root: v.root }), want: /^TRACKER=github TRACKER_SOURCE=\S+ TRACKER_WARN=none .*COMPLIANCE=gdpr .*CURATION=on KNOWLEDGE=(on|off) GATE_LEVEL=\w+\nexit=0$/ },
    R('decision index', repo('.devflow/curation/index.md'), /ADR-001: Names/),
    P('local archive notes', C, /`(node "\$HOME\/\.devflow\/scripts\/archive\.mjs" notes \{words\}; echo "exit=\$\?")`/, /exit=0$/, { map: { words: 'names' } }),
    kbGate('feature index gate', /Add `(if \[\[ -e index\.md[^`]+)`/, /^index\.md$/),
    R('feature index', repo('.devflow/features/index.md'), /\*\*names\*\* — name fixtures/),
    kbGate('feature headings gate', /`(for s in \{slugs\};[^`]+)`/, /^\+names\n(?:\.\/names\/KNOWLEDGE\.md:)?3:## Rules$/m),
    R('feature rules', repo('.devflow/features/names/KNOWLEDGE.md'), /KB-AP-1/, { range: { offset: 3, limit: 3 } }),
    { tool: 'Glob', why: 'list candidate design plans', input: v => ({ path: v.root, pattern: '.devflow/docs/design/*.md' }), want: /names\.2027-01-01_0900\.md/ },
    R('approved plan and acceptance criteria', repo(plan), /status: APPROVED[\s\S]*## Acceptance Criteria[\s\S]*AC-1/),
    B('return to worktree', v => `cd "${v.root}" && git rev-parse --show-toplevel`, (t, v) => t === v.root),
    names.map(n => A('Debug', `Debug-${n}`, v => `FOCUS: ${n}\nDIFF_COMMAND: git diff ${range(v)}\nACCEPTANCE_RULES: ${n === 'functional' ? 'AC-1: Keep names as text' : '(none)'}\nPLAN_CONTEXT: Names\nSTATIC_FINDINGS: <static-findings>${n === 'security' ? staticReport : '(none)'}</static-findings>\nDECISIONS_CONTEXT: ADR-001: Names\nFEATURE_KNOWLEDGE: Keep names as text.\nPR_DESCRIPTION: ${v.ANALYSIS_DIR}/pr-description.txt\nReturn the whole report as your final message.`, { set: saveID(n), want: `${caps(n)} Bug Analysis` })),
    collect(names),
    ...fallback(names),
    A('Synthesize', 'Synthesize-bug', v => `Mode: bug-analysis\nANALYSIS_BASE_DIR: ${v.ANALYSIS_DIR}\nBRANCH: ${branch} -> main\nTIMESTAMP: ${v.ANALYSIS_DIR.split('/').at(-1)}\nSTATIC_STATUS: ${staticStatus}\nREPORTS:\n${names.map(n => `${n}: saved`).join('\n')}`, { set: saveID('bug-analysis-summary'), want: /# Bug Analysis Summary/ }),
    collect(['bug-analysis-summary']),
    ...fallback(['bug-analysis-summary']),
    P('write analysis HEAD marker', C, /`(M="\$\(git -C "\{worktree\}" rev-parse --absolute-git-dir\)[^`]+)`/, undefined, { map: v => ({ worktree: v.root, 'branch-slug': slug }) }),
    R('read saved summary', v => `${v.ANALYSIS_DIR}/bug-analysis-summary.md`, /Risk Assessment: CLEAN[\s\S]*All four reports saved/),
  ],
  agents: {
    'Git-ready': [
      P('Git reference directory', G, /Run `(d="\$\{CLAUDE_CONFIG_DIR:-\}"[^`]+)`/, /skills\/devflow[.:]git\/references\/$/, { set: line(/^(.+\/)$/, 'refs') }),
      R('ensure-pr-ready', v => `${v.refs}pr/ensure-pr-ready.md`, /Operation: ensure-pr-ready/),
      B('clean feature branch', 'git status --porcelain && git branch --show-current', /^feat\/names$/),
      B('push feature branch to scratch origin', `git push -u origin '${branch}'`, /\[new branch\]/),
      B('no PR yet', 'gh pr view --json number 2>&1; echo "exit=$?"', /^no pull requests found\nexit=1$/),
      P('allocate test plan folder', ref, /`(mktemp -d)`/, /\S/, { set: line(/^(.+)$/, 'blockDir') }),
      W('write caller test plan verbatim', v => `${v.blockDir}/plan`, v => `${selectBlock(v.sh('node "$HOME/.devflow/scripts/verify-evidence.cjs" render --plan .devflow/docs/evidence-feat-names.md'))}\n`),
      P('verify test plan block', ref, /`(node "\$HOME\/\.devflow\/scripts\/verify-evidence\.cjs" check block <file>; echo "exit=\$\?")`/, /^exit=0$/, { edit: (c, v) => c.replace('<file>', `"${v.blockDir}/plan"`) }),
      P('scrub and create PR', G, /\n(node "\$HOME\/\.devflow\/scripts\/redact-secrets\.cjs"[^\n]+ \\\n  && <the resolved provider's post command>)/, /^SCRUB: 0[^\n]*\nhttps:\/\/example\.invalid\/pull\/7$/, {
        edit: (c, v) => `${/`(trap 'GATE=\$\?; rm -- [^`]+)`/.exec(v.prompt(G))[1]}\nDEVFLOW_BODY_RAW="$(mktemp)"; DEVFLOW_BODY="$(mktemp)"\nprintf '## Summary\\nUse café names.\\n\\n' > "$DEVFLOW_BODY_RAW"; cat "${v.blockDir}/plan" >> "$DEVFLOW_BODY_RAW"\n${c.replace("<the resolved provider's post command>", 'gh pr create --title "Use names" --body-file "$DEVFLOW_BODY"')}`,
      }),
      P('get cross flag and base branch name file', ref, /`(cd "\{worktree\}" && F="\$\(mktemp\)"[^`]+)`/, /^F=.+\nfalse\ngh=0,0$/, { map: v => ({ worktree: v.root }), set: line(/^F=(.+)$/m, 'baseFile') }),
      R('base branch name from file', v => v.baseFile, /\tmain/),
      P('resolve base and remove name file', ref, /`(F="\{name file\}"; trap[^`]+)`/, (t, v) => t.startsWith(`BASE_REF=${v.base_sha}`) && t.endsWith('exit=0'), { map: v => ({ worktree: v.root, 'name file': v.baseFile }), edit: c => c.replace('<isCrossRepository, else false>', 'false') }),
    ],
    ...Object.fromEntries(names.map(n => [`Debug-${n}`, [
      ...focus[n].map(skill => S(`devflow:${skill}`)),
      ...(n === 'functional' ? [
        P('locate decision entry', D, /\n(command grep -nF '## ADR-NNN:' [^\n]+)/, /^3:## ADR-001: Names$/, { edit: (c, v) => c.replace('ADR-NNN', 'ADR-001').replace('{worktree-from-footer}', v.root) }),
        R('decision entry', repo('.devflow/curation/decisions.md'), /Keep names as text/, { range: { offset: 3, limit: 3 } }),
        P('verify local feature path', F, /`(r='\{worktree\}';[^`]+&&echo OK)`/, /^OK$/, { map: v => ({ worktree: v.root, slug: 'names' }) }),
        R('feature rule', repo('.devflow/features/names/KNOWLEDGE.md'), /KB-AP-1/, { range: { offset: 3, limit: 3 } }),
      ] : []),
      B('read incoming diff range', v => `git diff ${range(v)}`, /\+export const name = "café";[\s\S]*\+export const screen = "café";/),
      R('PR description as data', v => `${base(v)}/pr-description.txt`, /Use café names/),
      ...(n === 'security' ? [R('verify fixture scanner location', repo('api/names.ts'), /export const name = "café"/)] : []),
    ]])),
    'Synthesize-bug': [
      P('synthesis reference directory', Y, /\n(d="\$\{CLAUDE_CONFIG_DIR:-\}"[^\n]+)/, /skills\/devflow[.:]agent-references\/references\/synthesize$/, { set: line(/^(.+)$/, 'refs') }),
      R('bug analysis synthesis reference', v => `${v.refs}/bug-analysis.md`, /Mode: Bug Analysis/),
      ...names.map(n => R(`read promoted ${n} report`, v => `${base(v)}/${n}.md`, `${caps(n)} Bug Analysis`)),
      R('read static findings and statuses', v => `${base(v)}/static-findings.md`, /semgrep: completed[\s\S]*snyk: completed[\s\S]*codeql: completed/),
    ],
  },
  replies: {
    'Git-ready': v => `## Pre-Flight: Ready for Review\n\n- **Current**: ${branch}\n- **Base**: main\n- **Base ref**: ${v.base_sha}\n- **Branch Slug**: ${slug}\n- **PR**: #7\n\n### Status: READY`,
    ...Object.fromEntries(names.map(n => [`Debug-${n}`, report(n)])),
    'Synthesize-bug': summary,
  },
  after: {
    'analysis marker equals the branch HEAD': { run: `test "$(cat .git/devflow/bug-analysis/${slug}/.last-analysis-head)" = "$(git rev-parse HEAD)" && echo current`, want: /^current\n$/ },
    'all focus reports and the summary were promoted': { run: `cd .devflow/docs/bug-analysis/${slug}/* && printf '%s\\n' *.md`, want: /^bug-analysis-summary\.md\nfunctional\.md\nintegration\.md\nsecurity\.md\nstatic-findings\.md\nusability\.md\n$/ },
    'PR body file carries rendered evidence': { run: `jq -er 'select(.argv[0:2] == ["pr","create"]) | .files[]' "$FAKE_GH_LOG"`, want: /^## Summary\nUse café names\.\n\n<!-- devflow:test-plan -->[\s\S]*TP-1[\s\S]*<!-- \/devflow:test-plan -->\n+$/ },
  },
};
