import { A, B, P, POLICY, R, S, SETTINGS, W, line } from './lib.mjs';

const C = 'commands/devflow/release.md';
const G = 'agents/devflow/git.md';
const T = 'agents/devflow/track.md';
const V = 'agents/devflow/validate.md';
const gitRef = name => `skills/devflow:git/references/pr/${name}.md`;
const trackRef = name => `skills/devflow:git/references/tracker/github/${name}.md`;
const contract = 'skills/devflow:git/references/tracker/_contract.md';
const create = gitRef('create-release');
const gather = trackRef('gather-release-evidence');
const back = trackRef('backlink-shipped-issues');
const assoc = trackRef('associate-release');
const tag = 'v1.1.0';
const version = '1.1.0';
const notes = '## v1.1.0\n\n- Add café names.\n';
const shipped = '## Shipped Issues\n- #42\n';
const config = '# Release flow\n\n## Packages\n- package.json\n- package-lock.json\n\n## Pre-release Checks\n- Version strategy: semver-auto\n\n## Changelog\n- CHANGELOG.md\n\n## Build & Test\n- npm run build\n- npm test\n\n## Publish\n- GitHub release from a tag\n\n## Post-release\n- No next-dev version\n';
const inRepo = name => v => `${v.root}/${name}`;
const sha = /^[0-9a-f]{40}$/;
const commit = /^[0-9a-f]+ feat: add café names \(#7\)$/;
const trace = /^TRACE from:v1\.0\.0 scanned:1 traced:1 untraced:0 exempt:0 unmatched:0 bound:ok[\s\S]*\nexit=0$/;
const roots = P('resolve worktree and ledger', C, /(node "\$HOME\/\.devflow\/scripts\/resolve-root\.cjs"[^\n]*)/, (t, v) => t === `WORKTREE=${v.root}\nLEDGER=${v.root}\nexit=0`, { map: v => ({ start: v.root }) });
const gitRoot = P('Git reference directory', G, /Run `(d="\$\{CLAUDE_CONFIG_DIR:-\}"[^`]+)`/, /skills\/devflow[.:]git\/references\/$/, { set: line(/^(.+\/)$/, 'refs') });
const trackRoot = P('Track reference directory', T, /\n(d="\$\{CLAUDE_CONFIG_DIR:-\}"[^\n]+)/, /skills\/devflow[.:]git\/references$/, { set: line(/^(.+)$/, 'refs') });
const tracker = name => [trackRoot,
  R('tracker contract', v => `${v.refs}/tracker/_contract.md`, /Tracker provider resolution/),
  P('tracker settings', contract, /`(node "\$HOME\/\.devflow\/scripts\/resolve-settings\.cjs"[^`]+)`/, /^TRACKER=github TRACKER_SOURCE=\S+ TRACKER_WARN=none .*GATE_LEVEL=\w+\nexit=0$/, { map: v => ({ root: v.root }) }),
  R(name, v => `${v.refs}/tracker/github/${name}.md`, `Operation: ${name}`),
];
const capture = (command, result) => P(command, V, /call: `(LOG=\$\(mktemp\)[^`]+)`/, result, {
  edit: c => c.replace('<command>', command),
});
const pkg = v => `{"name":"diag-release","version":"${v}","scripts":{"build":"node check.cjs build","test":"node check.cjs test"}}\n`;
const lock = v => `{"name":"diag-release","version":"${v}","lockfileVersion":3,"packages":{"":{"name":"diag-release","version":"${v}"}}}\n`;
const checkpoint = (v, phase) => JSON.stringify({ VERSION: version, phase, RELEASE_EVIDENCE: { COMMIT_LIST: v.commits, SHIPPED_ISSUES: '#42', SHIPPED_SECTION: shipped, SHIPPED_GRAMMAR: 'github', TRACE_MAP: v.trace, status: 'READY' }, ...(v.releaseSha ? { RELEASE_SHA: v.releaseSha } : {}) }, null, 2) + '\n';
const save = (phase, check = true) => [
  ...(check ? [P(`checkpoint is ignored (${phase})`, C, /`(git check-ignore -q \.release\/\.progress\.json)`/)] : []),
  W(`checkpoint (${phase})`, inRepo('.release/.progress.json'), v => checkpoint(v, phase)),
];
const fakeUrl = 'https://example.invalid/owner/repo/releases/tag/v1.1.0';
const noOutput = /^(?:\(Bash completed with no output\))?$/;

export default {
  command: '/devflow:release',
  init: ['--compliance', 'gdpr', '--curation', '--plugin=release'],
  autocrlf: 'false',
  setup: `
    export npm_config_cache="$HOME/.npm-cache"
    printf '%s' '${pkg('1.0.0')}' > package.json
    printf '%s' '${lock('1.0.0')}' > package-lock.json
    printf "console.log(process.argv[2] + ' ok')\\n" > check.cjs
    printf '# Changelog\\n\\n## Unreleased\\n\\n## v1.0.0\\n\\n- First release.\\n' > CHANGELOG.md
    printf '.devflow/\\n' > .gitignore
    mkdir -p .devflow/features/names .devflow/curation .release
    printf -- '- **names** — name fixtures\\n' > .devflow/features/index.md
    printf '# Names\\n\\n## Rules\\n\\n- **KB-AP-1** Keep names.\\n' > .devflow/features/names/KNOWLEDGE.md
    printf '# Active decisions\\n\\nNo active decisions.\\n' > .devflow/curation/index.md
    printf '# Conventions\\n\\n## Version Names\\n\\nTag: vX.Y.Z\\n\\n## Version PR Titles\\n\\nTitle: vX.Y.Z\\n' > .devflow/conventions.md
    git add . && git commit -qm 'chore: start fixture' && git tag v1.0.0
    printf '# Changelog\\n\\n## Unreleased\\n\\n- Add café names.\\n\\n## v1.0.0\\n\\n- First release.\\n' > CHANGELOG.md
    git commit -qam 'feat: add café names (#7)'
    git tag marker
    git init -q --bare ../origin.git && git remote add origin ../origin.git
    git push -q -u origin main --tags && git remote set-head origin main
    echo "SET featureSha=$(git rev-parse HEAD)"`,
  gh: [
    { match: '^api repos/\\{owner\\}/\\{repo\\} --jq \\.default_branch$', out: 'main\n' },
    { match: '^api --method GET repos/\\{owner\\}/\\{repo\\}/contents/\\.devflow/project\\.json ', exit: 1, err: 'HTTP 404\n' },
    { match: '^auth status$', out: 'Logged in\n' },
    { match: '^api repos/owner/repo --jq', out: 'owner/repo\n' },
    { match: '^pr list --state merged --search merged:>=\\d{4}-\\d{2}-\\d{2} --limit 200 --json number,mergeCommit,closingIssuesReferences$', out: '[{"number":7,"mergeCommit":null,"closingIssuesReferences":[{"number":42,"repository":{"owner":{"login":"owner"},"name":"repo"}}]}]\n' },
    { match: '^release view v1\\.1\\.0 --json url -q \\.url$', exit: 1, err: 'release not found\n' },
    { match: '^release create v1\\.1\\.0 --notes-file .+$', out: `${fakeUrl}\n` },
    { match: '^api user --jq \\.login$', out: 'viewer\n' },
    { match: '^issue view 42 --json comments --jq ', out: '' },
    { match: '^issue comment 42 --body-file .+$', out: 'https://example.invalid/issue/42#comment\n' },
    { match: '^api --method POST repos/owner/repo/milestones -f title=v1\\.1\\.0$', out: '{"number":9,"node_id":"M_9"}\n' },
    { match: '^api graphql -F owner=owner -F name=repo -F query=@', out: '{"data":{"repository":{"i42":{"id":"I_42","milestone":null}}}}\n' },
    { match: '^api graphql -F query=@', out: '{"data":{"m42":{"issue":{"number":42}}}}\n' },
  ],
  main: [
    R('fresh release config is absent', inRepo('.release/RELEASE-FLOW.md'), /File does not exist/),
    { ...SETTINGS(C), map: v => ({ root: v.root }) },
    roots,
    R('decision index', inRepo('.devflow/curation/index.md'), /No active decisions/),
    P('local archive notes', C, /`(node "\$HOME\/\.devflow\/scripts\/archive\.mjs" notes \{words\}; echo "exit=\$\?")`/, /exit=0$/, { map: { words: 'names release' } }),
    P('feature index gate', C, /Each Bash: `(r='\{worktree\}';[^`]+&&)`/, /^index\.md$/, {
      map: v => ({ worktree: v.root }), edit: (c, v) => c + /Add `(if \[\[ -e index\.md[^`]+)`/.exec(v.prompt(C))[1],
    }),
    R('feature index', inRepo('.devflow/features/index.md'), /\*\*names\*\* — name fixtures/),
    P('feature rules gate', C, /Each Bash: `(r='\{worktree\}';[^`]+&&)`/, /^\+names\n(?:\.\/names\/KNOWLEDGE\.md:)?\d+:## Rules$/m, {
      map: v => ({ worktree: v.root }), edit: (c, v) => c + /`(for s in \{slugs\};[^`]+)`/.exec(v.prompt(C))[1].replace('{slugs}', 'names'),
    }),
    R('feature rules', inRepo('.devflow/features/names/KNOWLEDGE.md'), /KB-AP-1/, { range: { offset: 3, limit: 3 } }),
    B('return to release root after the feature checks', v => `cd "${v.root}" && git rev-parse --show-toplevel`, (t, v) => t === v.root),
    { ...POLICY(C), want: /^EVIDENCE_POLICY=required SOURCE=\S+ REF=main\b[^\n]*\nexit=0$/ },
    R('npm manifest', inRepo('package.json'), /"version":"1\.0\.0"/),
    R('npm lockfile', inRepo('package-lock.json'), /"version":"1\.0\.0"/),
    R('changelog signals', inRepo('CHANGELOG.md'), /## Unreleased[\s\S]*Add café names/),
    P('tag format', C, /`(git tag -l)`/, /^marker\nv1\.0\.0$/),
    P('commit conventions', C, /`(git log --oneline -20)`/, /^[0-9a-f]+ feat: add café names \(#7\)\n[0-9a-f]+ chore: start fixture$/),
    R('version naming conventions', inRepo('.devflow/conventions.md'), /Tag: vX\.Y\.Z/),
    W('learn release config', inRepo('.release/RELEASE-FLOW.md'), config),
    W('release ignore file', inRepo('.release/.gitignore'), '.lock/\n'),
    P('choose last release tag for semver-auto', C, /`(node "\$HOME\/\.devflow\/scripts\/release-trace\.cjs" last-tag)`/, /^LAST_TAG v1\.0\.0$/),
    // The release command does not name this operation. Probe it before the bump.
    A('Git', 'Git-list', 'OPERATION: gather-commit-list', { want: /COMMIT_LIST: [0-9a-f]+ feat: add café names \(#7\)\s+### Status: OK/ }),
    P('clean tree before release', C, /`(git status --porcelain -- [^`]+)`/, noOutput),
    B('new tag is absent', `git tag -l ${tag}`, noOutput),
    A('Validate', 'Validate-release', 'VALIDATION_SCOPE: full'),
    A('Track', 'Track-gather', v => `OPERATION: gather-release-evidence\nWORKTREE_PATH: ${v.root}`, { set: (t, v) => {
      line(/COMMIT_LIST\n\s*([^\n]+)/, 'commits')(t, v);
      line(/(TRACE from:v1\.0\.0 scanned:1 traced:1 untraced:0 exempt:0 unmatched:0 bound:ok)/, 'trace')(t, v);
    }, want: /SHIPPED_ISSUES\s+#42[\s\S]*### Status: READY/ }),
    { ...P('checkpoint initially visible', C, /`(git check-ignore -q \.release\/\.progress\.json)`/, /^exit=1$/, { edit: c => `${c}; echo "exit=$?"` }) },
    P('ignore checkpoint', C, /`(printf '[^']+\.progress\.json[^']+' >> \.release\/\.gitignore)`/),
    ...save('pre-release'),
    ...save('confirmed'),
    W('bump package version', inRepo('package.json'), pkg(version)),
    W('bump lock version', inRepo('package-lock.json'), lock(version)),
    ...save('version'),
    W('move unreleased notes', inRepo('CHANGELOG.md'), `# Changelog\n\n## Unreleased\n\n${notes}\n## v1.0.0\n\n- First release.\n`),
    ...save('changelog'),
    S('devflow:git'),
    P('stage release files only', C, /`(git add -- \{version files\}[^`]+)`/, undefined, { map: { 'version files': 'package.json package-lock.json', changelog: 'CHANGELOG.md' } }),
    B('commit release and read its SHA', `git commit -qm 'chore(release): ${tag}' && git rev-parse HEAD`, sha, { set: line(/^([0-9a-f]{40})$/, 'releaseSha') }),
    ...save('commit'),
    P('release commit is on HEAD', C, /`(git merge-base --is-ancestor \{RELEASE_SHA\} HEAD)`/, undefined, { map: v => ({ RELEASE_SHA: v.releaseSha }) }),
    P('push branch to scratch origin', C, /`(git push -u origin HEAD)`/, /(?:main -> main|set up to track)/),
    ...save('push'),
    A('Git', 'Git-release', v => `OPERATION: create-release\nWORKTREE_PATH: ${v.root}\nVERSION: ${version}\nRELEASE_SHA: ${v.releaseSha}\nRELEASE_WORKFLOW: (none)\nCHANGELOG_CONTENT:\n${notes}\nCOMMIT_LIST: ${v.commits}\nSHIPPED_GRAMMAR: github\nSHIPPED_SECTION:\n${shipped}`, { want: /Release Created[\s\S]*example\.invalid/ }),
    ...save('tag and release'),
    A('Track', 'Track-backlink', v => `OPERATION: backlink-shipped-issues\nWORKTREE_PATH: ${v.root}\nVERSION: ${version}\nSHIPPED_ISSUES: #42`, { want: /Posted: 1[\s\S]*COMPLETE/ }),
    ...save('backlink'),
    A('Track', 'Track-associate', v => `OPERATION: associate-release\nWORKTREE_PATH: ${v.root}\nVERSION: ${version}\nSHIPPED_ISSUES: #42`, { want: /Added: 1[\s\S]*COMPLETE/ }),
    ...save('associate'),
    B('remove checkpoint on success', 'rm -- .release/.progress.json && test ! -e .release/.progress.json'),
  ],
  agents: {
    'Validate-release': [
      B('validation HEAD', 'git rev-parse HEAD', (t, v) => t === v.featureSha),
      R('validation manifest', inRepo('package.json'), /"build":"node check\.cjs build".*"test":"node check\.cjs test"/),
      capture('npm run build --cache "$HOME/.npm-cache"', /^LOG=.+\n[\s\S]*build ok\n\nEXIT=0$/),
      capture('npm test --cache "$HOME/.npm-cache"', /^LOG=.+\n[\s\S]*test ok\n\nEXIT=0$/),
    ],
    'Track-gather': [
      ...tracker('gather-release-evidence'),
      R('provider rate signals', v => `${v.refs}/tracker/github/backlink-shipped-issues.md`, /Provider signals \(GitHub\)/),
      P('nearest tag is not necessarily a release', gather, /`(git describe --tags --abbrev=0 2>\/dev\/null)`/, /^marker$/),
      P('last release tag', gather, /`(node "\$HOME\/\.devflow\/scripts\/release-trace\.cjs" last-tag)`/, /^LAST_TAG v1\.0\.0$/, { set: line(/^LAST_TAG (.+)$/, 'last_tag') }),
      P('range commit list', gather, /`(git log --oneline '\{last_tag\}\.\.HEAD')`/, commit, { set: line(/^(.+)$/, 'commits') }),
      P('range commit bodies', gather, /`(git log --format=%B)`/, /^feat: add café names \(#7\)$/, { edit: (c, v) => `${c} '${v.last_tag}..HEAD'` }),
      B('local origin is configured', 'git remote get-url origin', /^\.\.\/origin\.git$/),
      B('GitHub CLI login status', 'gh auth status', /^Logged in$/),
      P('repository identity', gather, /`(gh api 'repos\/\{owner\}\/\{repo\}' --jq '[^']+')`/, /^owner\/repo$/, { map: { owner: 'owner', repo: 'repo' } }),
      P('release tag UTC date', gather, /`(TAG_DATE=\$\(TZ=UTC [^`]+)`/, /^\d{4}-\d{2}-\d{2}$/, { edit: c => `${c}; printf '%s\\n' "$TAG_DATE"`, set: line(/^(.+)$/, 'tagDate') }),
      P('merged pull requests', gather, /`(gh pr list --state merged --search[^`]+)`/, /"number":7[\s\S]*"number":42/, { edit: (c, v) => `TAG_DATE='${v.tagDate}'; ${c}` }),
      P('range commit IDs', gather, /`(git rev-list '\{last_tag\}\.\.HEAD')`/, (t, v) => t === v.featureSha),
      P('trace map with the merged PR commit', gather, /`(node "\$HOME\/\.devflow\/scripts\/release-trace\.cjs" map[^`]+)`/, trace, { edit: (c, v) => `${/`(trap 'rm -- "\$T"' EXIT; T="\$\(mktemp\)")`/.exec(v.prompt(gather))[1]}; printf '%s\\n' '${v.featureSha}' > "$T"; ${c}`, set: line(/^(TRACE[^\n]*)/m, 'trace') }),
    ],
    'Git-list': [
      gitRoot,
      R('gather-commit-list', v => `${v.refs}pr/gather-commit-list.md`, /Operation: gather-commit-list/),
      P('nearest tag', gitRef('gather-commit-list'), /`(git describe --tags --abbrev=0 2>\/dev\/null)`/, /^marker$/),
      P('last release tag', gitRef('gather-commit-list'), /`(node "\$HOME\/\.devflow\/scripts\/release-trace\.cjs" last-tag)`/, /^LAST_TAG v1\.0\.0$/, { set: line(/^LAST_TAG (.+)$/, 'last_tag') }),
      P('commit list before release commit', gitRef('gather-commit-list'), /`(git log --oneline '\{last_tag\}\.\.HEAD')`/, commit, { set: line(/^(.+)$/, 'commits') }),
    ],
    'Git-release': [
      gitRoot,
      R('create-release', v => `${v.refs}pr/create-release.md`, /Operation: create-release/),
      R('release conventions', inRepo('.devflow/conventions.md'), /## Version Names[\s\S]*## Version PR Titles/),
      P('check annotated tag name', create, /`(git check-ref-format "refs\/tags\/\{tag\}")`/, noOutput, { map: { tag } }),
      P('tag does not exist here', create, /`(git rev-parse -q --verify [^`]+)`/, /^exit=1$/, { map: { tag }, edit: c => `${c}; echo "exit=$?"` }),
      P('tag does not exist on origin', create, /`(git ls-remote origin [^`]+)`/, /^exit=0$/, { map: { tag }, edit: c => `${c}; echo "exit=$?"` }),
      B('verify clean tree', 'git status --porcelain', noOutput),
      B('annotate the release tag', `git tag -a '${tag}' "$(git rev-parse HEAD)" -m 'Add café names.'`, noOutput),
      B('push tag to scratch origin', `git push origin 'refs/tags/${tag}'`, /\[new tag\]/),
      P('allocate shipped section folder', create, /`(mktemp -d)`/, /\S/, { set: line(/^(.+)$/, 'shipDir') }),
      W('write shipped section', v => `${v.shipDir}/shipped.md`, shipped),
      P('check shipped section and remove temp', create, /`(F="\{shipped file\}"; node [^`]+)`/, /^## Shipped Issues\n- #42\nSHIPPED kept:2 refused:0\nexit=0$/, { map: v => ({ 'shipped file': `${v.shipDir}/shipped.md`, 'admitted grammar': 'github' }) }),
      P('no existing release', create, /`(gh release view "\{tag\}" --json url -q \.url)`/, /release not found\nexit=1$/, { map: { tag }, edit: c => `${c} 2>&1; echo "exit=$?"` }),
      P('scrub notes and create GitHub release', create, /`(gh release create "\{tag\}" --notes-file "\$DEVFLOW_NOTES")`/, /^SCRUB: 0[^\n]*\nhttps:\/\/example\.invalid\/owner\/repo\/releases\/tag\/v1\.1\.0$/, {
        map: { tag }, edit: (c, v) => {
          const p = v.prompt(G);
          const trap = /`(trap 'GATE=\$\?; rm -- [^`]+)`/.exec(p)[1];
          const scrub = /\n(node "\$HOME\/\.devflow\/scripts\/redact-secrets\.cjs"[^\n]+) \\\n/.exec(p)[1].replaceAll('DEVFLOW_BODY', 'DEVFLOW_NOTES');
          return `${trap}\nDEVFLOW_NOTES_RAW="$(mktemp)"; DEVFLOW_NOTES="$(mktemp)"\ncat > "$DEVFLOW_NOTES_RAW" <<'NOTES'\n${notes}\n## Commits\n$(not expanded)\n\n${shipped}NOTES\n${scrub} && ${c}`.replace('$(not expanded)', v.sh('git log --oneline v1.0.0..HEAD~1'));
        },
      }),
    ],
    'Track-backlink': [
      ...tracker('backlink-shipped-issues'),
      P('look up viewer once', back, /`(gh api user --jq '\.login')`/, /^viewer$/, { set: line(/^(.+)$/, 'viewer') }),
      P('check viewer comments for the marker', back, /`(gh issue view \{number\}[^`]+)`/, noOutput, { map: { number: 42 }, edit: (c, v) => `VIEWER_LOGIN='${v.viewer}'; ${c}` }),
      P('scrub and post the back-link', back, /\n(trap 'GATE=\$\?;[^\n]+\nnode [^\n]+\n  && gh issue comment[^\n]+)/, /^SCRUB: 0[^\n]*\nhttps:\/\/example\.invalid\/issue\/42#comment$/, {
        map: { number: 42 }, edit: c => c.replace('\nnode ', `\nDEVFLOW_BODY_RAW="$(mktemp)"; DEVFLOW_BODY="$(mktemp)"\ncat > "$DEVFLOW_BODY_RAW" <<'BODY'\n<!-- devflow:shipped ${tag} -->\nThis was shipped in ${tag}.\nBODY\nnode `),
      }),
    ],
    'Track-associate': [
      ...tracker('associate-release'),
      R('provider rate signals', v => `${v.refs}/tracker/github/backlink-shipped-issues.md`, /Backpressure rung/),
      P('create milestone in scratch gh', assoc, /`(gh api --method POST[^`]+)`/, /\{"number":9,"node_id":"M_9"\}\nexit=0$/, {
        map: { owner: 'owner', repo: 'repo', BARE_VERSION: version }, edit: (c, v) => `${/`(trap 'rm -- "\$F"' EXIT; F="\$\(mktemp\)")`/.exec(v.prompt(assoc))[1]}; ${c.replace('; echo', '; r=$?; cat "$F"; echo').replace('exit=$?', 'exit=$r')}`,
      }),
      P('read issue node and milestone', assoc, /`(gh api graphql -F owner=[^`]+)`/, /"id":"I_42","milestone":null/, {
        map: { owner: 'owner', repo: 'repo' }, edit: (c, v) => `${/`(trap 'rm -- "\$F"' EXIT; F="\$\(mktemp\)")`/.exec(v.prompt(assoc))[1]}\ncat > "$F" <<'QUERY'\nquery($owner:String!, $name:String!){ repository(owner:$owner, name:$name){ i42: issue(number:42){ id milestone{ number } } } }\nQUERY\n${c}`,
      }),
      P('assign issue to milestone', assoc, /`(gh api graphql -F query=@"\$F")`/, /"m42":\{"issue":\{"number":42\}\}/, {
        edit: (c, v) => `${/`(trap 'rm -- "\$F"' EXIT; F="\$\(mktemp\)")`/.exec(v.prompt(assoc))[1]}\ncat > "$F" <<'QUERY'\nmutation { m42: updateIssue(input:{id:"I_42", milestoneId:"M_9"}){ issue{ number } } }\nQUERY\n${c}`,
      }),
    ],
  },
  replies: {
    'Validate-release': v => `## Validation Report\n\n### Status: PASS\n\nHEAD: ${v.featureSha}\n\nBoth commands passed.`,
    'Track-gather': v => `## Release Evidence\n\n### COMMIT_LIST\n${v.commits}\n\n### SHIPPED_ISSUES\n#42\n\nSHIPPED_GRAMMAR: github\n\n### SHIPPED_SECTION\n${shipped}\n### TRACE_MAP\n${v.trace}\n\n### Status: READY`,
    'Git-list': v => `COMMIT_LIST: ${v.commits}\n### Status: OK`,
    'Git-release': `## Release Created\n**Version**: ${tag}\n**URL**: ${fakeUrl}\n**Not in the release**: none`,
    'Track-backlink': '## Shipped Issues Back-linked\n- Posted: 1\n### Status: COMPLETE',
    'Track-associate': '## Release Associated\n**Marker**: v1.1.0 (created)\n- Added: 1\n### Status: COMPLETE',
  },
  after: {
    'version files and changelog agree': { run: `node -p '[require("./package.json").version,require("./package-lock.json").version,require("./package-lock.json").packages[""].version].join(" ")'; grep -A 2 '^## v1.1.0$' CHANGELOG.md`, want: /^1\.1\.0 1\.1\.0 1\.1\.0\n## v1\.1\.0\n\n- Add café names\.\n$/ },
    'annotated tag and origin branch point to release commit': { run: `test "$(git cat-file -t '${tag}')" = tag && test "$(git rev-parse '${tag}^{commit}')" = "$(git rev-parse HEAD)" && test "$(git --git-dir=../origin.git rev-parse '${tag}^{commit}')" = "$(git rev-parse HEAD)" && test "$(git --git-dir=../origin.git rev-parse main)" = "$(git rev-parse HEAD)" && git log -1 --format=%s`, want: /^chore\(release\): v1\.1\.0\n$/ },
    'posted file contents and only fixture gh calls': { run: `jq -ers '[.[] | select(.answered == null)] | length == 0' "$FAKE_GH_LOG"; jq -er 'select(.argv[0:2] == ["release","create"] or .argv[0:2] == ["issue","comment"]) | .files[]' "$FAKE_GH_LOG"`, want: /^true\n## v1\.1\.0[\s\S]*## Commits\n[0-9a-f]+ feat: add café names \(#7\)[\s\S]*## Shipped Issues\n- #42\n+[\s\S]*<!-- devflow:shipped v1\.1\.0 -->\nThis was shipped in v1\.1\.0\.\n+$/ },
    'clean repo with no progress file': { run: 'test ! -e .release/.progress.json && test -z "$(git status --porcelain)" && echo clean', want: /^clean\n$/ },
  },
};
